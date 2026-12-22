const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDatabase, seedCompanies, id, migration, isolationMigration } = require('./helpers/tenant-test-database.cjs');

const target = '20261222010000_social_manual_recovery.sql';
const parts = [
  { content: 'Mensagem sintética para conferir', media: [] },
  { content: '', media: ['https://cdn.facebook.com/recovery-fixture.jpg'] },
];
const denied = /social_(?:forbidden|claim_required|invalid|review|delivery)/;
const asISO = value => value == null ? null : new Date(value).toISOString();

// Actual migration history, isolated PostgreSQL and synthetic data only. The
// interleavings below exercise both operation orders; a single PGlite connection
// does not simulate concurrent PostgreSQL sessions or prove lock contention.
(async () => {
  const db = await createDatabase();
  try {
    const history = fs.readdirSync(path.resolve(__dirname, '../../../supabase/migrations'))
      .filter(name => name.endsWith('.sql') && name > isolationMigration && name < target).sort();
    for (const name of history) await db.exec(migration(name));
    await seedCompanies(db);
    await db.query(`INSERT INTO broker_accounts(id,company_id,name,name_key,password_hash,role,active,email,email_key)
      VALUES($1,$2,'Corretor revisão','corretor revisão','scrypt-v1$fixture','broker',true,'review@example.test','review@example.test')`, [id(12), id(1)]);

    const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
    const row = async message => (await db.query(`SELECT company_id,thread_id,status,source,external_id,error_code,
      delivery_reviewed_at,delivery_reviewed_by,batch_key,actor_id FROM social_messages WHERE id=$1`, [message])).rows[0];
    const owner = company => id(company * 10 + 1);
    const accounts = new Map();
    for (const company of [1, 2]) {
      accounts.set(company, await scalar('SELECT bind_instagram_account($1,$2,$3,$4,$5,$6,$7)', [
        id(company), owner(company), String(400 + company), `Instagram ${company} sintético`,
        'encrypted-fixture-only', 'v26.0', new Date(Date.now() + 86400000).toISOString(),
      ]));
    }
    let sequence = 7000;
    const incoming = (thread, external = `incoming-${++sequence}`) => scalar(
      "SELECT receive_social_message($1,$2,$3,$4,'Mensagem recebida sintética','[]',NULL,$5)",
      [accounts.get(thread.company), thread.leadId, thread.recipient, external, new Date().toISOString()]);
    const freshThread = async (company = 1) => {
      const number = ++sequence, recipient = String(number), leadId = id(number);
      const received = await scalar("SELECT receive_social_message($1,$2,$3,$4,'Olá','[]',NULL,$5)", [
        accounts.get(company), leadId, recipient, `incoming-${number}`, new Date().toISOString(),
      ]);
      const thread = { company, id: received.threadId, leadId, recipient, incomingId: received.messageId };
      await scalar("SELECT social_handoff($1,$2,$3,'human')", [id(company), owner(company), thread.id]);
      return thread;
    };
    const enqueue = (thread, key, batchParts = [parts[0]], source = 'human', actor = owner(thread.company), reply = null) => scalar(
      'SELECT enqueue_social_batch($1,$2,$3,$4,$5,$6,$7)',
      [id(thread.company), thread.id, actor, key, JSON.stringify(batchParts), source, reply]);
    const enqueueOne = (thread, key, source = 'human', actor = owner(thread.company), reply = null, content = parts[0].content) => scalar(
      'SELECT enqueue_social_message($1,$2,$3,$4,$5,$6,$7,$8)',
      [id(thread.company), thread.id, actor, key, content, '[]', source, reply]);
    const claim = (thread, message, company = thread.company) => scalar('SELECT claim_social_message($1,$2)', [id(company), message]);
    const finish = (thread, message, state, external = null, company = thread.company) => scalar(
      'SELECT finish_social_message($1,$2,$3,$4,$5,$6)',
      [id(company), message, state, external, state === 'sent' ? null : 'fixture_result', state === 'sent' ? null : 'Resultado sintético.']);
    const review = (thread, message, actor = owner(thread.company), company = thread.company, threadId = thread.id) => scalar(
      'SELECT review_social_message($1,$2,$3,$4)', [id(company), actor, threadId, message]);
    const recover = (company = null, limit = 100) => scalar('SELECT recover_stale_social_manual($1,$2)', [company == null ? null : id(company), limit]);
    const age = messages => db.query("UPDATE social_messages SET updated_at=clock_timestamp()-interval '3 minutes' WHERE id=ANY($1::uuid[])", [messages]);
    const inbox = async (thread, actor = owner(thread.company), company = thread.company) => {
      const contacts = await scalar("SELECT read_social_inbox($1,$2,'instagram',$3)", [id(company), actor, thread.id]);
      return contacts.find(contact => contact.id === thread.id);
    };
    const states = async messages => Promise.all(messages.map(async message => (await row(message)).status));
    const assertRecovery = (result, uncertain, cancelled) => {
      assert.equal(result.uncertain, uncertain);
      assert.equal(result.cancelled, cancelled);
      assert.equal(result.recovered, uncertain + cancelled);
    };
    const legacyManual = async (thread, state = 'unknown', source = 'human', batch = null) => {
      const message = id(++sequence);
      await db.query(`INSERT INTO social_messages(id,company_id,thread_id,direction,content,request_key,batch_key,status,source,actor_id,error_code)
        VALUES($1,$2,$3,'outgoing','Mensagem anterior à proteção',$4,$5,$6,$7,$8,'fixture_interrupted')`,
      [message, id(thread.company), thread.id, `legacy-${message}`, batch, state, source, owner(thread.company)]);
      return message;
    };

    // Preserve existing rows, including a process that stopped with later parts
    // still pending, while applying the additive migration.
    const interrupted = await freshThread();
    const interruptedIds = await enqueue(interrupted, 'pre-migration-interrupted', parts);
    assert.ok(await claim(interrupted, interruptedIds[0]));
    await age(interruptedIds);
    await db.exec(migration(target));
    assert.equal((await row(interruptedIds[0])).delivery_reviewed_at, null);
    assert.equal((await row(interruptedIds[0])).delivery_reviewed_by, null);
    await db.exec('SET ROLE service_role');

    const whatsappBefore = await scalar('SELECT count(*)::int FROM messages');
    const outgoingBefore = await scalar("SELECT count(*)::int FROM social_messages WHERE direction='outgoing'");
    assertRecovery(await recover(2), 0, 0);
    assert.deepEqual(await states(interruptedIds), ['sending', 'pending'], 'a tenant-scoped sweep cannot alter another tenant');
    assertRecovery(await recover(1), 1, 1);
    assert.deepEqual(await states(interruptedIds), ['unknown', 'failed']);
    assert.equal((await row(interruptedIds[0])).error_code, 'dispatch_interrupted');
    assert.equal((await row(interruptedIds[1])).error_code, 'manual_interrupted');
    assert.equal(await scalar("SELECT count(*)::int FROM social_messages WHERE direction='outgoing'"), outgoingBefore, 'recovery never creates another outbound intent');
    assertRecovery(await recover(1), 0, 0);
    assert.deepEqual(await enqueue(interrupted, 'pre-migration-interrupted', parts), interruptedIds, 'replay returns the original terminal batch');
    assert.equal(await claim(interrupted, interruptedIds[0]), null, 'an uncertain attempt cannot be claimed again');
    assert.equal(await claim(interrupted, interruptedIds[1]), null, 'cancelled remainder cannot be claimed again');
    await assert.rejects(() => enqueue(interrupted, 'fresh-id-after-interruption'), /social_delivery_review_required/);
    await assert.rejects(() => enqueueOne(interrupted, 'single-after-interruption'), /social_delivery_review_required/);
    assert.equal(await finish(interrupted, interruptedIds[0], 'failed'), 'unknown', 'a late failure cannot erase uncertainty');
    assert.equal(await finish(interrupted, interruptedIds[0], 'sent', 'mid.late-receipt'), 'sent');
    assert.deepEqual(await states(interruptedIds), ['sent', 'failed'], 'late receipt never revives cancelled photos');
    assert.deepEqual(await enqueue(interrupted, 'pre-migration-interrupted', parts), interruptedIds);
    assert.equal(await claim(interrupted, interruptedIds[1]), null);
    const receipt = await row(interruptedIds[0]);
    assert.equal(await finish(interrupted, interruptedIds[0], 'unknown'), 'sent');
    assert.equal(await finish(interrupted, interruptedIds[0], 'sent', 'mid.different-receipt'), 'sent');
    assert.equal((await row(interruptedIds[0])).external_id, receipt.external_id, 'terminal receipt is immutable');
    assert.equal(await finish(interrupted, interruptedIds[0], 'sent', 'mid.foreign', 2), null);
    assert.equal((await row(interruptedIds[0])).external_id, receipt.external_id);
    const alreadySentReview = await review(interrupted, interruptedIds[0]);
    assert.equal(alreadySentReview.status, 'sent');
    assert.equal((await row(interruptedIds[0])).delivery_reviewed_at, null, 'receipt before review is not fabricated as human evidence');

    // The inverse ordering also preserves the receipt and does not downgrade it.
    const completed = await freshThread();
    const [completedId] = await enqueue(completed, 'finish-before-sweep');
    assert.ok(await claim(completed, completedId));
    await age([completedId]);
    assert.equal(await finish(completed, completedId, 'sent', 'mid.before-sweep'), 'sent');
    assertRecovery(await recover(1), 0, 0);
    assert.equal((await row(completedId)).external_id, 'mid.before-sweep');
    const lateThreadTime = await scalar('SELECT last_message_at FROM social_threads WHERE id=$1', [completed.id]);
    assert.ok(Number.isFinite(new Date(lateThreadTime).getTime()), 'receipt and thread timestamp are persisted together');

    // Before this migration, unknown and pending siblings were separate PATCHes.
    // A process could stop between them. A late receipt must close that legacy
    // remainder immediately, without relying on the two-minute stale sweep.
    const legacyBatch = await freshThread();
    const legacyBatchIds = await enqueue(legacyBatch, 'legacy-unknown-plus-pending', parts);
    assert.ok(await claim(legacyBatch, legacyBatchIds[0]));
    await db.query("UPDATE social_messages SET status='unknown',error_code='dispatch_interrupted' WHERE id=$1", [legacyBatchIds[0]]);
    assert.equal(await finish(legacyBatch, legacyBatchIds[0], 'sent', 'mid.legacy-late'), 'sent');
    assert.deepEqual(await states(legacyBatchIds), ['sent', 'failed'], 'late receipt must close legacy unknown+pending without reopening the batch');
    assert.deepEqual(await enqueue(legacyBatch, 'legacy-unknown-plus-pending', parts), legacyBatchIds);
    assert.equal(await claim(legacyBatch, legacyBatchIds[1]), null, 'legacy pending cannot resume after the late receipt');

    const legacyReview = await freshThread();
    const legacyReviewIds = await enqueue(legacyReview, 'legacy-review-plus-pending', parts);
    assert.ok(await claim(legacyReview, legacyReviewIds[0]));
    await db.query("UPDATE social_messages SET status='unknown',error_code='dispatch_interrupted' WHERE id=$1", [legacyReviewIds[0]]);
    assert.equal((await review(legacyReview, legacyReviewIds[0])).status, 'unknown');
    assert.deepEqual(await states(legacyReviewIds), ['unknown', 'failed'], 'review must close legacy pending before releasing a new intent');
    assert.equal(await claim(legacyReview, legacyReviewIds[1]), null, 'review cannot authorize continuation of the old batch');
    assert.equal(await finish(legacyReview, legacyReviewIds[0], 'sent', 'mid.legacy-review-late'), 'sent');
    assert.equal(await claim(legacyReview, legacyReviewIds[1]), null, 'receipt after review still cannot continue the old batch');

    for (const terminal of ['unknown', 'failed']) {
      const legacyTerminal = await freshThread();
      const terminalIds = await enqueue(legacyTerminal, `legacy-${terminal}-sibling`, parts);
      assert.ok(await claim(legacyTerminal, terminalIds[0]));
      await db.query('UPDATE social_messages SET status=$1,error_code=$2 WHERE id=$3', [terminal, 'fixture_legacy_terminal', terminalIds[0]]);
      if (terminal === 'unknown') {
        // Simulate already-reviewed legacy data without invoking the new review
        // cleanup. The claim itself must remain a final duplicate-prevention gate.
        await db.query('UPDATE social_messages SET delivery_reviewed_at=now(),delivery_reviewed_by=$1 WHERE id=$2', [owner(1), terminalIds[0]]);
      }
      assert.equal(await claim(legacyTerminal, terminalIds[1]), null, `${terminal} sibling cannot be bypassed by a direct claim`);
      assert.equal((await row(terminalIds[1])).status, 'failed');
      assert.equal((await row(terminalIds[1])).error_code, 'manual_delivery_blocked');
    }

    // New work cannot overlap an unfinished batch, even through the individual
    // message RPC. Existing parts remain claimable once the previous part ends.
    const fresh = await freshThread();
    const freshIds = await enqueue(fresh, 'fresh-batch', parts);
    const pendingInbox = await inbox(fresh);
    assert.equal(pendingInbox.deliveryPending, true);
    assert.equal(pendingInbox.deliveryReviewCount, 0);
    await assert.rejects(() => enqueue(fresh, 'overlapping-batch'), /social_delivery_pending/);
    await assert.rejects(() => enqueueOne(fresh, 'overlapping-single'), /social_delivery_pending/);
    await assert.rejects(() => enqueueOne(fresh, 'fresh-batch:99'), /social_delivery_pending/, 'a forged batch-shaped key cannot bypass the single-message guard');
    await assert.rejects(() => scalar('SELECT enqueue_social_message_in_batch($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
      id(1), fresh.id, owner(1), 'fresh-batch:2', parts[0].content, '[]', 'human', null, 'fresh-batch',
    ]), error => error.code === '42501', 'service_role cannot invoke the sibling-excluding internal helper');
    assert.equal(await claim(fresh, freshIds[0], 2), null);
    assert.deepEqual(await states(freshIds), ['pending', 'pending'], 'foreign tenant cannot acquire a provider claim');
    for (const invalid of ['pending', 'sending', 'received', null]) await assert.rejects(() => finish(fresh, freshIds[0], invalid), /social_invalid/);
    await assert.rejects(() => finish(fresh, freshIds[0], 'sent'), /social_invalid/, 'a sent result requires a nonempty provider receipt');
    assert.equal(await finish(fresh, freshIds[0], 'sent', 'mid.without-claim'), 'pending', 'finalization cannot claim pending work');
    await assert.rejects(() => review(fresh, freshIds[0]), denied);
    assert.ok(await claim(fresh, freshIds[0]));
    await assert.rejects(() => review(fresh, freshIds[0]), denied);
    await age([freshIds[1]]);
    assertRecovery(await recover(1), 0, 0);
    assert.deepEqual(await states(freshIds), ['sending', 'pending'], 'an old pending part cannot cancel a batch with a recent live send');
    assert.equal(await finish(fresh, freshIds[0], 'sent', 'mid.fresh-first'), 'sent');
    assert.equal(await claim(fresh, freshIds[1]), null, 'stale manual pending cannot be revived by replay');
    assert.equal((await row(freshIds[1])).status, 'failed');
    assert.equal(await finish(fresh, freshIds[1], 'sent', 'mid.unclaimed-photo'), 'failed');
    const failedReview = await review(fresh, freshIds[1]);
    assert.equal(failedReview.status, 'failed');
    assert.equal((await row(freshIds[1])).delivery_reviewed_at, null);
    const [validNext] = await enqueue(fresh, 'explicit-next-intent');
    assert.ok(await claim(fresh, validNext));
    await finish(fresh, validNext, 'sent', 'mid.next-intent');

    // Cancel pending-only abandoned batches with no provider call, bound each
    // sweep, and leave recent/other-tenant work available.
    const boundedA = await freshThread(), boundedB = await freshThread(2);
    const [boundedAId] = await enqueue(boundedA, 'bounded-a');
    const [boundedBId] = await enqueue(boundedB, 'bounded-b', [parts[0]], 'workflow');
    await age([boundedAId, boundedBId]);
    assertRecovery(await recover(null, 1), 0, 1);
    assert.deepEqual((await states([boundedAId, boundedBId])).sort(), ['failed', 'pending']);
    assertRecovery(await recover(null, 1), 0, 1);
    assert.deepEqual(await states([boundedAId, boundedBId]), ['failed', 'failed']);
    for (const invalid of [0, -1, 101, null]) await assert.rejects(() => recover(null, invalid), /social_invalid/);
    assertRecovery(await scalar('SELECT recover_stale_social_manual()'), 0, 0);

    const claimFirst = await freshThread();
    const [claimFirstId] = await enqueue(claimFirst, 'claim-before-age');
    assert.ok(await claim(claimFirst, claimFirstId));
    assertRecovery(await recover(1), 0, 0);
    await finish(claimFirst, claimFirstId, 'sent', 'mid.live-claim');
    const sweepFirst = await freshThread();
    const [sweepFirstId] = await enqueue(sweepFirst, 'sweep-before-claim');
    await age([sweepFirstId]);
    assertRecovery(await recover(1), 0, 1);
    assert.equal(await claim(sweepFirst, sweepFirstId), null);

    // Explicit human review changes only evidence and must follow current claim,
    // tenant and portfolio permission. A renewed receipt remains authoritative.
    const reviewed = await freshThread();
    const [reviewedId] = await enqueue(reviewed, 'review-authorization');
    assert.ok(await claim(reviewed, reviewedId));
    assert.equal(await finish(reviewed, reviewedId, 'unknown'), 'unknown');
    const unknownBefore = await row(reviewedId);
    await assert.rejects(() => review(reviewed, reviewedId, owner(2), 2), denied);
    await assert.rejects(() => review(reviewed, reviewedId, owner(2)), denied);
    await assert.rejects(() => review(reviewed, reviewedId, id(12)), denied, 'same company is insufficient without current claim');
    await assert.rejects(() => review(reviewed, reviewedId, owner(1), 1, fresh.id), denied, 'message must belong to supplied conversation');
    await assert.rejects(() => review(reviewed, reviewed.incomingId), denied, 'incoming messages cannot be reviewed as outbound uncertainty');
    await db.query('UPDATE social_threads SET assigned_broker_id=$1,assigned_to=$2 WHERE id=$3', [id(12), 'Corretor revisão', reviewed.id]);
    await db.query('UPDATE leads SET assigned_to=$1 WHERE id=$2', ['Corretor revisão', reviewed.leadId]);
    await assert.rejects(() => review(reviewed, reviewedId), denied, 'an owner must explicitly hold this attendance before review');
    await db.query('UPDATE broker_accounts SET active=false WHERE id=$1', [id(12)]);
    await assert.rejects(() => review(reviewed, reviewedId, id(12)), denied);
    await db.query('UPDATE broker_accounts SET active=true WHERE id=$1', [id(12)]);
    await db.query('UPDATE leads SET assigned_to=$1 WHERE id=$2', ['Outro corretor', reviewed.leadId]);
    await assert.rejects(() => review(reviewed, reviewedId, id(12)), denied, 'stale thread claim cannot bypass portfolio reassignment');
    await db.query('UPDATE leads SET assigned_to=$1 WHERE id=$2', ['Corretor revisão', reviewed.leadId]);
    const reviewedResult = await review(reviewed, reviewedId, id(12));
    assert.equal(reviewedResult.messageId, reviewedId);
    assert.equal(reviewedResult.status, 'unknown', 'review is not delivery confirmation');
    assert.ok(Number.isFinite(Date.parse(reviewedResult.reviewedAt)));
    const reviewedRow = await row(reviewedId);
    assert.equal(reviewedRow.status, unknownBefore.status);
    assert.equal(reviewedRow.external_id, unknownBefore.external_id);
    assert.equal(reviewedRow.error_code, unknownBefore.error_code);
    assert.equal(reviewedRow.delivery_reviewed_by, id(12));
    assert.equal(asISO(reviewedRow.delivery_reviewed_at), asISO(reviewedResult.reviewedAt));
    assert.equal(asISO((await review(reviewed, reviewedId, id(12))).reviewedAt), asISO(reviewedResult.reviewedAt));
    await db.query('UPDATE social_threads SET assigned_broker_id=$1,assigned_to=$2 WHERE id=$3', [owner(1), 'Dono 1', reviewed.id]);
    await db.query('UPDATE leads SET assigned_to=$1 WHERE id=$2', ['Dono 1', reviewed.leadId]);
    await review(reviewed, reviewedId);
    assert.equal((await row(reviewedId)).delivery_reviewed_by, id(12), 'idempotent review preserves the first reviewer');
    assert.equal((await inbox(reviewed)).deliveryReviewCount, 0);
    const [afterReview] = await enqueue(reviewed, 'explicit-intent-after-review');
    assert.ok(await claim(reviewed, afterReview));
    await finish(reviewed, afterReview, 'sent', 'mid.after-review');
    assert.equal(await finish(reviewed, reviewedId, 'sent', 'mid.after-human-review'), 'sent');
    assert.equal((await row(reviewedId)).delivery_reviewed_by, id(12));
    assert.equal(asISO((await row(reviewedId)).delivery_reviewed_at), asISO(reviewedResult.reviewedAt));
    await assert.rejects(() => db.query('UPDATE social_messages SET delivery_reviewed_by=$1,delivery_reviewed_at=now() WHERE id=$2', [owner(2), reviewedId]), error => error.code === '23503');

    // Older unknown messages are deliberately seeded as legacy data: the new
    // enqueue guards would now prevent this accumulation in one conversation.
    const older = await freshThread();
    const olderIds = [];
    for (let index = 0; index < 7; index++) olderIds.push(await legacyManual(older));
    await db.query("UPDATE social_messages SET occurred_at=now()-interval '1 hour' WHERE id=ANY($1::uuid[])", [olderIds]);
    for (let index = 0; index < 45; index++) await incoming(older);
    let olderInbox = await inbox(older);
    assert.equal(olderInbox.deliveryPending, false);
    assert.equal(olderInbox.deliveryReviewCount, 7);
    assert.equal(olderInbox.deliveryReviewMessages.length, 6);
    assert.ok(olderInbox.messages.every(message => !olderIds.includes(message.id)), 'uncertainties are outside the recent 40/41-message history');
    assert.ok(olderInbox.deliveryReviewMessages.every(message => olderIds.includes(message.id)), 'separate review list exposes only this conversation’s uncertainties');
    assert.equal(await inbox(older, owner(2), 2), undefined);
    assert.equal(await inbox(older, id(12)), undefined, 'another broker cannot inspect review contents');
    for (let remaining = 7; remaining > 0; remaining--) {
      await assert.rejects(() => enqueue(older, `blocked-with-${remaining}-unknown`), /social_delivery_review_required/);
      assert.equal(olderInbox.deliveryReviewCount, remaining);
      await review(older, olderInbox.deliveryReviewMessages[0].id);
      olderInbox = await inbox(older);
    }
    assert.equal(olderInbox.deliveryReviewCount, 0);
    assert.deepEqual(olderInbox.deliveryReviewMessages, []);
    const [afterAllReviews] = await enqueue(older, 'all-reviews-complete');
    assert.ok(await claim(older, afterAllReviews));
    await finish(older, afterAllReviews, 'sent', 'mid.all-reviewed');

    // A queued AI turn from before the guard cannot pass an unresolved manual
    // delivery. The prepared turn is real, not a trigger-disabled fixture.
    const automated = await freshThread();
    await scalar("SELECT social_handoff($1,$2,$3,'automatic')", [id(1), owner(1), automated.id]);
    const aiInbound = await incoming(automated);
    const reply = 'Resposta automática sintética';
    const profile = await scalar('SELECT social_ai_profile($1,$2)', [id(1), automated.leadId]);
    const prepared = await scalar("SELECT prepare_social_ai_turn($1,$2,$3,'{}',$4,false,$5)", [id(1), automated.id, aiInbound.messageId, reply, JSON.stringify(profile)]);
    assert.equal(prepared.ready, true);
    const [queuedAI] = await enqueue(automated, 'queued-ai-before-manual-uncertainty', [{ content: reply, media: [] }], 'ai', null, aiInbound.messageId);
    await age([queuedAI]);
    assertRecovery(await recover(1), 0, 0);
    assert.equal((await row(queuedAI)).status, 'pending', 'manual sweep does not cancel old AI work');
    const legacyUnknown = await legacyManual(automated);
    await assert.rejects(() => enqueue(automated, 'new-ai-through-unknown', [{ content: reply, media: [] }], 'ai', null, aiInbound.messageId), /social_delivery_review_required/);
    await assert.rejects(() => enqueueOne(automated, 'single-ai-through-unknown', 'ai', null, aiInbound.messageId, reply), /social_delivery_review_required/);
    assert.equal(await claim(automated, queuedAI), null);
    assert.equal((await row(queuedAI)).status, 'failed');
    assert.equal((await row(queuedAI)).error_code, 'manual_delivery_blocked');
    await age([queuedAI]);
    assertRecovery(await recover(1), 0, 0);
    assert.equal((await row(queuedAI)).error_code, 'manual_delivery_blocked', 'manual recovery leaves AI state alone');
    await scalar("SELECT social_handoff($1,$2,$3,'human')", [id(1), owner(1), automated.id]);
    await db.query("UPDATE social_messages SET status='unknown' WHERE id=$1", [queuedAI]);
    await assert.rejects(() => review(automated, queuedAI), denied, 'manual review does not confer AI delivery');
    await review(automated, legacyUnknown);

    // Orphan legacy pending rows in another manual batch must not bypass a
    // blocked conversation merely because enqueue already happened earlier.
    const orphan = await freshThread();
    const blocker = await legacyManual(orphan);
    const orphanPending = await legacyManual(orphan, 'pending', 'workflow', 'orphan-batch');
    assert.equal(await claim(orphan, orphanPending), null);
    assert.equal((await row(orphanPending)).status, 'failed');
    assert.equal((await row(orphanPending)).error_code, 'manual_delivery_blocked');
    assert.equal((await row(blocker)).status, 'unknown');
    assert.equal(await scalar('SELECT count(*)::int FROM messages'), whatsappBefore, 'social recovery and review never write WhatsApp history');

    for (const role of ['anon', 'authenticated']) {
      await db.exec(`RESET ROLE; SET ROLE ${role}`);
      try {
        await assert.rejects(() => recover(), error => error.code === '42501');
        await assert.rejects(() => finish(orphan, blocker, 'sent', 'mid.forbidden'), error => error.code === '42501');
        await assert.rejects(() => review(orphan, blocker), error => error.code === '42501');
        await assert.rejects(() => inbox(orphan), error => error.code === '42501');
        await assert.rejects(() => db.query('SELECT delivery_reviewed_at,delivery_reviewed_by FROM social_messages'), error => error.code === '42501');
      } finally { await db.exec('RESET ROLE'); }
    }
    console.log(`PASS social manual recovery SQL: ${history.length + 1} post-isolation migrations, bounded no-send recovery, both receipt/claim orderings, abandoned batch cancellation, persistent duplicate prevention, authorized honest review, late receipts, old-history visibility, tenant/role isolation and unchanged WhatsApp. Interleavings only; no concurrent-session lock test or external network.`);
  } finally { await db.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
