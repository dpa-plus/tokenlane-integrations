'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const register = require('../nodes/tokenlane');

const key = 'example-key';
const model = 'team/maintenance-v1.2';
const categories = [
  { label: 'repair', meaning: 'Inspect or repair a machine' },
  { label: 'other', meaning: 'Unclear or unrelated' },
];
const decision = { instructions: 'Who should review this note?', categories, threshold: 0.8 };
function setup(t, config = {}, type = 'tokenlane', apiKey = key) {
  const registry = {};
  const calls = [];
  let catalogue;
  const RED = {
    nodes: {
      registerType(name, Ctor, opts) {
        registry[name] = { Ctor, opts };
      },
      createNode(node, opts) {
        const events = new EventEmitter();
        node.on = events.on.bind(events);
        node.emit = events.emit.bind(events);
        node.status = () => {};
        if (opts.id === 'account') node.credentials = { apiKey };
      },
      getNode(id) {
        return id === 'account' ? account : undefined;
      },
    },
    httpAdmin: {
      get(path, permission, fn) {
        catalogue = fn;
      },
    },
    auth: {
      needsPermission() {
        return () => {};
      },
    },
  };
  register(RED);
  const account = new registry['tokenlane-account'].Ctor({ id: 'account' });
  const node = new registry[type].Ctor({ account: 'account', model, operation: 'chat', ...config });
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    calls.push({ url: String(url), ...opts, body: opts.body && JSON.parse(opts.body) });
    return handler(url, opts);
  });
  let handler = () => Response.json({});
  function run(payload, extra = {}) {
    const outputs = [];
    return new Promise((resolve, reject) => {
      node.emit(
        'input',
        { payload, _msgid: '42', ...extra },
        (data) => outputs.push(data),
        (err) => (err ? reject(err) : resolve(outputs)),
      );
    });
  }
  return {
    calls,
    run,
    node,
    registry,
    catalogue,
    reply: (fn) => {
      handler = fn;
    },
  };
}

test('A chat forwards only the configured request and keeps flow properties', async (t) => {
  const { run, reply, calls, registry } = setup(t, {
    instructions: 'Summarize',
    sort: 'latency',
    zdr: true,
    noTrain: true,
    noFallback: true,
  });
  assert.equal(registry['tokenlane-account'].opts.credentials.apiKey.type, 'password');
  reply(() =>
    Response.json({
      model: 'chosen',
      choices: [{ message: { content: 'Check seal.' }, finish_reason: 'stop' }],
      usage: { total_tokens: 18 },
    }),
  );
  const [out] = await run('Maintenance note', {
    topic: 'shift',
    apiKey: 'other',
    model: 'other',
    url: 'https://example.invalid',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.tokenlane.de/v1/chat/completions');
  assert.equal(calls[0].redirect, 'error');
  assert.equal(calls[0].headers.Authorization, 'Bearer ' + key);
  assert.equal(calls[0].body.model, model);
  assert.deepEqual(calls[0].body.messages, [
    { role: 'system', content: 'Summarize' },
    { role: 'user', content: 'Maintenance note' },
  ]);
  assert.deepEqual(calls[0].body.provider, {
    sort: 'latency',
    zdr: true,
    data_collection: 'deny',
    allow_fallbacks: false,
  });
  assert.equal(out.topic, 'shift');
  assert.equal(out.payload, 'Check seal.');
  assert.equal(out.tokenlane.model, 'chosen');
  assert.equal(out.tokenlane.usage.total_tokens, 18);
});

test('A truncated chat stops before it reaches the next node', async (t) => {
  const { run, reply } = setup(t);
  reply(() => Response.json({ choices: [{ message: { content: 'part' }, finish_reason: 'length' }] }));
  await assert.rejects(run('test'), /incomplete/i);
});

test('A typed decision routes the threshold itself to output one and lower values to review', async (t) => {
  const { run, reply, calls } = setup(t, decision, 'tokenlane-decision');
  for (const confidence of [0.8, 0.799, 0]) {
    reply(() => Response.json({ answers: { result: { type: 'choice', choice: 'repair', confidence } } }));
    const [[automatic, review]] = await run('Bearing temperature rose', { ticket: 'A1' });
    assert.equal(Boolean(review), confidence < 0.8);
    assert.equal(Boolean(automatic), confidence >= 0.8);
    const msg = automatic || review;
    assert.equal(msg.payload, 'repair');
    assert.equal(msg.ticket, 'A1');
    assert.equal(msg.tokenlane.confidence, confidence);
    assert.equal(msg.tokenlane.needsReview, confidence < 0.8);
  }
  assert.equal(calls[0].url, 'https://api.tokenlane.de/v1/systemone');
  assert.equal(calls[0].body.state, 'Bearing temperature rose');
  assert.equal(calls[0].body.questions.result.criteria.repair, categories[0].meaning);
});

test('Malformed confidence and unknown labels never reach either decision output', async (t) => {
  const { run, reply } = setup(t, decision, 'tokenlane-decision');
  for (const answer of [
    { choice: 'repair', confidence: 1.2 },
    { choice: 'unknown', confidence: 1 },
    { choice: 'repair', confidence: null },
  ]) {
    reply(() => Response.json({ answers: { result: { type: 'choice', ...answer } } }));
    await assert.rejects(run('test'), /decision/i);
  }
});

test('Ambiguous routing configurations are rejected before billing', async (t) => {
  for (const config of [
    { threshold: '' },
    { threshold: 1.1 },
    { categories: [categories[0], categories[0]] },
    { categories: [categories[0]] },
  ]) {
    const { calls, run } = setup(t, { ...decision, ...config }, 'tokenlane-decision');
    await assert.rejects(run('test'), /threshold|label|categor/i);
    assert.equal(calls.length, 0);
  }
});

test('PDF OCR preserves page boundaries and rejects invalid input and blank pages', async (t) => {
  const { calls, run, reply } = setup(t, { operation: 'ocr' });
  const pdf = Buffer.from('%PDF-1.6');
  await assert.rejects(run(Buffer.from('not a PDF')), /PDF/);
  assert.equal(calls.length, 0);
  reply(() => Response.json({ pages: [{ markdown: 'one' }, { markdown: 'two' }] }));
  const [msg] = await run(pdf);
  assert.equal(msg.payload, 'one\n\ntwo');
  assert.equal(msg.tokenlane.pages, 2);
  assert.equal(
    calls[0].body.document.document_url,
    'data:application/pdf;base64,' + pdf.toString('base64'),
  );
  reply(() => Response.json({ pages: [{ markdown: 'one' }, { markdown: ' ' }] }));
  await assert.rejects(run(pdf), /page/i);
});

test('Audio accepts a Buffer with a configured format and language', async (t) => {
  const { run, calls, reply } = setup(t, { operation: 'transcribe', format: 'wav', language: 'de' });
  reply(() => Response.json({ text: 'Schichtwechsel' }));
  const [msg] = await run(Buffer.from('RIFF'));
  assert.equal(msg.payload, 'Schichtwechsel');
  assert.deepEqual(calls[0].body.input_audio, { data: 'UklGRg==', format: 'wav' });
  assert.equal(calls[0].body.language, 'de');
  await assert.rejects(run('file:///etc/hosts'), /Buffer/);
});

test('The redaction output excludes detector details and blocks missed contacts', async (t) => {
  const { run, reply } = setup(t, { operation: 'redact', requireMatch: true });
  const address = 'someone@example.invalid';
  reply(() =>
    Response.json({ masked: 'Ask [EMAIL_1]', entities: [{ start: 4, entity: 'email', text: address }] }),
  );
  const [out] = await run('Ask ' + address);
  assert.equal(out.payload, 'Ask [EMAIL_1]');
  assert.equal(out.tokenlane.matches, 1);
  assert(!JSON.stringify(out).includes(address));
  for (const data of [
    { masked: address, entities: [] },
    { masked: 'x', entities: [] },
    { masked: address, entities: [{}] },
  ]) {
    reply(() => Response.json(data));
    await assert.rejects(run(address), /mask|redact/i);
  }
});

test('Embeddings return a finite vector for one text', async (t) => {
  const { run, reply, calls } = setup(t, { operation: 'embed' });
  reply(() => Response.json({ data: [{ index: 0, embedding: [0.3, -1] }] }));
  const [msg] = await run('Text');
  assert.deepEqual(msg.payload, [0.3, -1]);
  assert.equal(calls[0].body.input, 'Text');
  reply(() => Response.json({ data: [{ embedding: [null] }] }));
  await assert.rejects(run('Text'), /embedding/i);
});

test('Reranking maps scores back to the original texts and rejects invalid indices', async (t) => {
  const { run, reply, calls } = setup(t, { operation: 'rerank', topN: 2 });
  const payload = { query: 'Bearing', documents: ['Spare parts', 'Grease bearing'] };
  reply(() =>
    Response.json({
      results: [
        { index: 1, relevance_score: 0.92 },
        { index: 0, relevance_score: 0.1 },
      ],
    }),
  );
  assert.deepEqual((await run(payload))[0].payload[0], { index: 1, text: 'Grease bearing', score: 0.92 });
  assert.equal(calls[0].body.top_n, 2);
  for (const indices of [
    [0, 0],
    [1, 2],
    [-1, 0],
  ]) {
    reply(() => Response.json({ results: indices.map((index) => ({ index, relevance_score: 1 })) }));
    await assert.rejects(run(payload), /rank/i);
  }
});

test('Never send a request without credentials', async (t) => {
  const { calls, run } = setup(t, {}, 'tokenlane', '');
  await assert.rejects(run('x'), /key/i);
  assert.equal(calls.length, 0);
});

test('Upstream details and connection errors stay out of errors sent to Catch nodes', async (t) => {
  const { run, reply, calls } = setup(t);
  reply(() => Response.json({ error: { message: 'private' } }, { status: 403 }));
  await assert.rejects(run('test'), (e) => e.message.includes('403') && !e.message.includes('private'));
  reply(() => {
    throw Error('private');
  });
  await assert.rejects(run('test'), (e) => !e.message.includes('private'));
  assert.equal(calls.length, 2);
});

test('Closing the node cancels in-flight calls without sending an output', async (t) => {
  const { node, run, reply, calls } = setup(t);
  reply(
    (url, { signal }) =>
      new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
  );
  const request = run('pending');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => node.emit('close', false, resolve));
  assert.equal(calls[0].signal.aborted, true);
  assert.deepEqual(await request, []);
});

test('Public discovery filters by endpoint, caches the catalog and sends no secret', async (t) => {
  const { catalogue, reply, calls } = setup(t);
  reply(() =>
    Response.json({
      data: [
        { id: 'one/chat', name: 'Chat', endpoints: ['/v1/chat/completions'] },
        { id: 'two/transcribe', endpoints: ['/v1/audio/transcriptions'] },
        null,
        { id: 'three/other' },
      ],
    }),
  );
  let rows;
  for (let i = 0; i < 2; i++)
    await catalogue(
      {},
      {
        json: (result) => {
          rows = result;
        },
      },
    );
  assert.deepEqual(rows.chat, [{ id: 'one/chat', name: 'Chat' }]);
  assert.deepEqual(rows.transcribe, [{ id: 'two/transcribe', name: 'two/transcribe' }]);
  assert.deepEqual(rows.ocr, []);
  assert.equal(calls.length, 1);
  assert(!JSON.stringify(calls).includes(key));
});

test('Discovery failure does not block explicit IDs or expose remote errors', async (t) => {
  const { catalogue, reply, run } = setup(t);
  let code, output;
  reply(() => {
    throw Error('private');
  });
  await catalogue(
    {},
    {
      status(s) {
        code = s;
        return this;
      },
      json(data) {
        output = data;
      },
    },
  );
  assert.equal(code, 503);
  assert.match(output.error, /manually/);
  assert(!output.error.includes('private'));
  reply(() => Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
  assert.equal((await run('check'))[0].payload, 'ok');
});
