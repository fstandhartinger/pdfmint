'use strict';

const crypto = require('node:crypto');
const { query, tx } = require('./db');
const { config } = require('./config');
const { ApiError } = require('./errors');

const MAX_WEBHOOK_ATTEMPTS = 3;
const POLL_MS = Number(process.env.JOB_POLL_MS || 1500);

/**
 * The queue is a table rather than an in-memory list on purpose: a Render
 * redeploy restarts the process, and a job that only lived in memory would be
 * lost with no way for the caller to find out.
 */
async function enqueue(accountId, kind, request, webhookUrl, client = null) {
  const id = `job_${crypto.randomBytes(12).toString('base64url')}`;
  await query(
    `INSERT INTO jobs (id, account_id, kind, request, webhook_url, client)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, accountId, kind, JSON.stringify(request), webhookUrl || null, client],
  );
  return id;
}

async function get(accountId, id) {
  const { rows } = await query(
    `SELECT id, kind, status, result, error, attempts, created_at, started_at, finished_at
     FROM jobs WHERE id = $1 AND account_id = $2`,
    [id, accountId],
  );
  if (!rows.length) {
    throw new ApiError(404, 'job_not_found', `There is no job called "${id}" on this account.`, {
      hint: 'Job IDs are returned by an asynchronous request and look like job_XXXX. They belong to the account that created them.',
      docs: '/docs#async',
    });
  }
  const j = rows[0];
  return {
    job_id: j.id,
    kind: j.kind,
    status: j.status,
    created_at: j.created_at,
    started_at: j.started_at,
    finished_at: j.finished_at,
    attempts: j.attempts,
    ...(j.result || {}),
    ...(j.error ? { error: j.error } : {}),
  };
}

/** Claims one queued job, so two workers never take the same row. */
async function claim() {
  return tx(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
    );
    if (!rows.length) return null;
    await client.query(`UPDATE jobs SET status = 'running', started_at = now() WHERE id = $1`, [rows[0].id]);
    return rows[0];
  });
}

// A lease is longer than the HTTP timeout. An interrupted/ambiguous attempt is
// replayed with the same delivery ID and body; only recorded outcomes consume
// the three-attempt budget. Exactly-once HTTP is impossible: receivers dedupe ID.
async function claimDelivery() {
  return tx(async (client) => {
    const { rows } = await client.query(`SELECT * FROM job_webhooks
      WHERE (status = 'pending' AND next_attempt_at <= now())
         OR (status = 'delivering' AND lease_until <= now())
      ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!rows.length) return null;
    const delivery = rows[0];
    const token = crypto.randomBytes(18).toString('hex');
    let body = delivery.body;
    if (!body) {
      const p = delivery.payload;
      const { file_path: filePath, ...rest } = p.result || {};
      body = JSON.stringify(p.status === 'succeeded' ? {
        job_id: p.job_id, status: p.status, ...rest,
        ...(filePath ? { url: `${(config.publicUrl || '').replace(/\/$/, '')}${filePath}` } : {}),
      } : { job_id: p.job_id, status: p.status, error: p.error });
    }
    await client.query(`UPDATE job_webhooks SET status = 'delivering', body = $2,
      lease_token = $3, lease_until = now() + interval '18 seconds' WHERE job_id = $1`,
    [delivery.job_id, body, token]);
    return { ...delivery, body, lease_token: token };
  });
}

async function deliver(delivery) {
  let ok = false;
  let error = null;
  try {
    const { rows } = await query(`SELECT webhook_secret FROM accounts WHERE id = $1`, [delivery.account_id]);
    const secret = rows[0] && rows[0].webhook_secret;
    // A transient DB failure must not downgrade a signed notification to unsigned.
    if (!secret) throw new Error('Webhook signing secret unavailable');
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': 'PDFMint-Webhook/1',
      'X-PDFMint-Timestamp': timestamp,
      'X-PDFMint-Job-Id': delivery.job_id,
      'X-PDFMint-Delivery-Id': delivery.delivery_id,
      'X-PDFMint-Signature': `sha256=${crypto.createHmac('sha256', secret).update(`${timestamp}.${delivery.body}`).digest('hex')}`,
    };
    const res = await fetch(delivery.webhook_url, {
      method: 'POST', headers, body: delivery.body, signal: AbortSignal.timeout(15000),
    });
    ok = res.ok;
    error = ok ? null : `HTTP ${res.status}`;
    // Do not retain an unread response stream/socket between attempts.
    if (res.body) await res.body.cancel();
  } catch (e) { error = String(e.message || e).slice(0, 400); }
  const attempt = delivery.attempts + 1;
  // Fence a worker that resumes after its lease was reclaimed. The compatibility
  // attempts field is only a projection; the outbox owns retry/exhaustion state.
  await tx(async (client) => {
    const { rowCount } = await client.query(`UPDATE job_webhooks
      SET status = $3, attempts = $4, last_error = $5,
          next_attempt_at = now() + ($6 * interval '1 millisecond'),
          lease_token = NULL, lease_until = NULL,
          finished_at = CASE WHEN $3 IN ('delivered','exhausted') THEN now() ELSE NULL END
      WHERE job_id = $1 AND lease_token = $2 AND status = 'delivering'`,
    [delivery.job_id, delivery.lease_token, ok ? 'delivered' : attempt >= MAX_WEBHOOK_ATTEMPTS ? 'exhausted' : 'pending',
      attempt, error, attempt * 4000]);
    if (rowCount) await client.query(`UPDATE jobs SET attempts = GREATEST(attempts, $2) WHERE id = $1`,
      [delivery.job_id, attempt]);
  });
}

/**
 * `runner` is injected so this module does not depend on the route layer.
 * It receives (accountId, request) and resolves to the JSON body the
 * synchronous endpoint would have returned with output "url".
 */
function startWorker(runner) {
  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    let job = null;
    try {
      job = await claim();
      if (job) {
        const result = await runner(job);
        // `AND status = 'running'` so a cancellation that landed mid-render is not
        // silently overwritten by the result the caller already said they did not want.
        await query(`UPDATE jobs SET status = 'succeeded', result = $2, finished_at = now()
                      WHERE id = $1 AND status = 'running'`,
          [job.id, JSON.stringify(result)]);
        // The migration trigger atomically records the notification with this
        // transition, including transitions made by an old in-flight worker.
      }
    } catch (e) {
      if (job) {
        const error = {
          code: e.code || 'render_failed',
          message: String(e.message || e).slice(0, 400),
          ...(e.hint ? { hint: e.hint } : {}),
        };
        await query(`UPDATE jobs SET status = 'failed', error = $2, finished_at = now()
                      WHERE id = $1 AND status = 'running'`,
          [job.id, JSON.stringify(error)]).catch(() => {});
      } else {
        console.warn('[jobs] worker tick failed:', e.message);
      }
    } finally {
      setTimeout(tick, job ? 50 : POLL_MS).unref();
    }
  };
  setTimeout(tick, 3000).unref();
  const stopDelivery = startWebhookWorker();

  // Anything left 'running' when the process died is retried ONCE, then failed.
  //
  // Without the attempts guard this is a crash loop: a document that exhausts
  // the renderer's memory kills the process before any catch block runs, so the
  // job stays 'running', gets requeued on the next boot, and takes the service
  // down again on a timer. One caller's document then becomes everyone's outage.
  const recoverStalled = async () => {
    const { rows: stale } = await query(`SELECT id FROM jobs
      WHERE status = 'running' AND started_at < now() - interval '10 minutes'`);
    // One job's failed refund must not roll back recovery of other accounts.
    for (const candidate of stale) await tx(async (client) => {
    const r = await client.query(`UPDATE jobs
            SET status      = CASE WHEN attempts >= 1 THEN 'failed' ELSE 'queued' END,
                started_at  = NULL,
                attempts    = attempts + 1,
                finished_at = CASE WHEN attempts >= 1 THEN now() ELSE NULL END,
                error       = CASE WHEN attempts >= 1 THEN
                  jsonb_build_object(
                    'code', 'renderer_crashed',
                    'message', 'The renderer stopped before this job finished, twice. The document is most likely too large to render.',
                    'hint', 'Split the document, or lower the page count, and try again.')
                  ELSE error END
          WHERE id = $1 AND status = 'running' AND started_at < now() - interval '10 minutes'
          RETURNING id, status`, [candidate.id]);
      const failed = r.rows.filter((j) => j.status === 'failed');
      // Transition, outbox entry and refund commit together. A killed worker or
      // database error cannot leave a failed row whose refund was never made.
      for (const j of failed) {
        await client.query(
          `UPDATE accounts SET credits_used = GREATEST(0, credits_used - 1)
             WHERE id = (SELECT account_id FROM jobs WHERE id = $1)`, [j.id],
        );
      }
      return r.rowCount;
    }).catch((e) => console.warn('[jobs] stalled recovery failed:', e.message));
  };
  const recoveryTick = async () => {
    if (stopped) return;
    await recoverStalled().catch((e) => console.warn('[jobs] stalled discovery failed:', e.message));
    setTimeout(recoveryTick, 60000).unref();
  };
  recoveryTick();

  return () => { stopped = true; stopDelivery(); };
}

/** Can remain running against the additive schema during an API binary rollback.
 * Never claims renders, changes quota, or runs a reaper. */
function startWebhookWorker() {
  let stopped = false;
  const deliveryTick = async () => {
    if (stopped) return;
    let delivery;
    try {
      delivery = await claimDelivery();
      if (delivery) await deliver(delivery);
    } catch (e) { console.warn('[jobs] delivery tick failed:', e.message); }
    finally { setTimeout(deliveryTick, delivery ? 50 : POLL_MS).unref(); }
  };
  setTimeout(deliveryTick, 3000).unref();
  return () => { stopped = true; };
}

/** Deletes finished jobs after a week so the table stays small. */
function startJobReaper() {
  const tick = () => query(`DELETE FROM jobs WHERE finished_at < now() - interval '7 days'
    AND NOT EXISTS (SELECT 1 FROM job_webhooks w WHERE w.job_id = jobs.id
      AND w.status IN ('pending','delivering'))`).catch(() => {});
  setInterval(tick, 6 * 3600 * 1000).unref();
}


/**
 * Cancels a queued or running job and gives the credit back.
 *
 * A queued job is stopped before it ever renders. A running one is already
 * inside Chromium in some worker, and this cannot reach in and kill that — but
 * marking it cancelled means the result is discarded, the stalled-job recovery
 * will not pick it up again, and the caller stops being billed for something
 * they no longer want. Before this existed the only way to stop a job that was
 * killing the renderer was an operator editing the database by hand.
 */
async function cancel(accountId, id) {
  // One statement, so the status change and the refund commit or fail together.
  // Two separate writes could leave a cancelled job whose credit never came back,
  // and a second cancel has no transition left to retry the refund with.
  const { rows } = await query(
    `WITH cancelled AS (
       UPDATE jobs
          SET status      = 'cancelled',
              finished_at = now(),
              error       = jsonb_build_object(
                              'code', 'job_cancelled',
                              'message', 'This job was cancelled before it finished.')
        WHERE id = $1 AND account_id = $2 AND status IN ('queued', 'running')
        RETURNING id, status
     ), refund AS (
       -- The credit was taken when the job was enqueued.
       UPDATE accounts SET credits_used = GREATEST(0, credits_used - 1)
        WHERE id = $2 AND EXISTS (SELECT 1 FROM cancelled)
     )
     SELECT id, status FROM cancelled`,
    [id, accountId],
  );
  if (rows.length) return { job_id: id, status: 'cancelled' };

  // Nothing was updated: either it is not this account's job, or it is finished.
  const { rows: found } = await query(
    `SELECT status FROM jobs WHERE id = $1 AND account_id = $2`, [id, accountId],
  );
  if (!found.length) {
    throw new ApiError(404, 'job_not_found', `There is no job called "${id}" on this account.`, {
      hint: 'Job IDs are returned by an asynchronous request and look like job_XXXX. They belong to the account that created them.',
      docs: '/docs#async',
    });
  }
  throw new ApiError(409, 'job_already_finished',
    `That job is already "${found[0].status}", so there is nothing left to cancel.`, {
      hint: 'Only a queued or running job can be cancelled. Fetch it with GET /v1/jobs/{id} to see the result.',
      docs: '/docs#async',
    });
}

module.exports = { enqueue, get, cancel, startWorker, startWebhookWorker, startJobReaper, MAX_WEBHOOK_ATTEMPTS };
