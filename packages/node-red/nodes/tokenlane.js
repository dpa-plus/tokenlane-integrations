'use strict';

const API = 'https://api.tokenlane.de/v1';
const endpoints = {
  chat: 'chat/completions',
  decide: 'systemone',
  redact: 'pii/redact',
  ocr: 'ocr',
  transcribe: 'audio/transcriptions',
  embed: 'embeddings',
  rerank: 'rerank',
};

class FlowError extends Error {}

function requireValue(condition, hint) {
  if (!condition) throw new FlowError(hint);
}

function text(value, field) {
  requireValue(typeof value === 'string' && value.trim(), 'Provide non-empty text in ' + field + '.');
  return value;
}

function providerOptions(config) {
  const options = {};
  if (config.sort && config.sort !== 'auto') {
    requireValue(
      ['price', 'latency', 'throughput'].includes(config.sort),
      'Select a valid route preference.',
    );
    options.sort = config.sort;
  }
  if (config.noFallback) options.allow_fallbacks = false;
  if (config.zdr) options.zdr = true;
  if (config.noTrain) options.data_collection = 'deny';
  return options;
}

function criteria(rows) {
  requireValue(
    Array.isArray(rows) && rows.length >= 2 && rows.length <= 255,
    'Provide 2 to 255 categories.',
  );
  const result = Object.create(null);
  for (const row of rows) {
    const label = text(row?.label, 'each label').trim();
    requireValue(
      /^[A-Za-z][A-Za-z0-9_]*$/.test(label) && !Object.hasOwn(result, label),
      'Use unique labels starting with a letter, followed by letters, digits or underscores.',
    );
    result[label] = text(row.meaning, 'each category description').trim();
  }
  return result;
}

function request(config, operation, input) {
  const model = text(config.model, 'Model').trim();
  requireValue(!/\s/.test(model), 'A model ID cannot contain spaces.');
  const body = { model };
  const policy = providerOptions(config);
  if (Object.keys(policy).length) body.provider = policy;
  switch (operation) {
    case 'chat': {
      body.messages = [];
      if (config.instructions?.trim()) body.messages.push({ role: 'system', content: config.instructions });
      body.messages.push({ role: 'user', content: text(input, 'msg.payload') });
      body.stream = false;
      if (config.maxTokens !== undefined && config.maxTokens !== '') {
        body.max_tokens = Number(config.maxTokens);
        requireValue(
          Number.isSafeInteger(body.max_tokens) && body.max_tokens > 0,
          'Max tokens must be a positive integer.',
        );
      }
      break;
    }
    case 'decide': {
      const threshold = Number(config.threshold);
      requireValue(
        String(config.threshold ?? '').trim() && threshold >= 0 && threshold <= 1,
        'Set a review threshold from 0 to 1.',
      );
      body.state = text(input, 'msg.payload');
      body.questions = {
        result: {
          type: 'choice',
          instructions: text(config.instructions, 'Question'),
          criteria: criteria(config.categories),
        },
      };
      break;
    }
    case 'redact':
      body.text = text(input, 'msg.payload');
      break;
    case 'ocr':
    case 'transcribe': {
      requireValue(Buffer.isBuffer(input) && input.length > 0, 'Pass a non-empty Buffer in msg.payload.');
      requireValue(input.length <= 25 * 1024 * 1024, 'Split files larger than 25 MiB before sending them.');
      if (operation === 'ocr') {
        requireValue(input.subarray(0, 5).toString() === '%PDF-', 'Pass a PDF in msg.payload.');
        body.document = {
          type: 'document_url',
          document_url: 'data:application/pdf;base64,' + input.toString('base64'),
        };
      } else {
        requireValue(
          ['wav', 'mp3', 'm4a', 'flac', 'ogg', 'webm'].includes(config.format),
          'Select the audio format.',
        );
        body.input_audio = { format: config.format, data: input.toString('base64') };
        if (config.language?.trim()) body.language = config.language.trim();
      }
      break;
    }
    case 'embed':
      body.input = text(input, 'msg.payload');
      break;
    case 'rerank': {
      body.query = text(input?.query, 'msg.payload.query');
      requireValue(
        Array.isArray(input?.documents) && input.documents.length,
        'Pass a non-empty array in msg.payload.documents.',
      );
      body.documents = input.documents.map((doc) => text(doc, 'each document'));
      const top = Number(config.topN);
      requireValue(Number.isSafeInteger(top) && top > 0, 'Top N must be a positive integer.');
      body.top_n = Math.min(input.documents.length, top);
      break;
    }
    default:
      throw new FlowError('Select a Tokenlane operation.');
  }
  return body;
}

function result(config, operation, body, data) {
  requireValue(data && typeof data === 'object' && !data.error, 'Tokenlane did not return a result.');
  const meta = { model: data.model || body.model };
  if (data.usage) meta.usage = data.usage;
  let value;
  switch (operation) {
    case 'chat': {
      const answer = data.choices?.[0];
      requireValue(
        answer?.finish_reason === 'stop',
        'Chat response incomplete. Check the token limit and model.',
      );
      value = text(answer.message?.content, 'the chat response');
      break;
    }
    case 'decide': {
      const answer = data.answers?.result;
      requireValue(
        answer?.type === 'choice' &&
          typeof answer.choice === 'string' &&
          Object.hasOwn(body.questions.result.criteria, answer.choice) &&
          Number.isFinite(answer.confidence) &&
          answer.confidence >= 0 &&
          answer.confidence <= 1,
        'Invalid decision. Review the input manually.',
      );
      value = answer.choice;
      meta.confidence = answer.confidence;
      meta.needsReview = answer.confidence < Number(config.threshold);
      break;
    }
    case 'ocr':
      requireValue(Array.isArray(data.pages) && data.pages.length, 'No OCR pages returned.');
      value = data.pages.map((page) => text(page?.markdown, 'each OCR page')).join('\n\n');
      meta.pages = data.pages.length;
      break;
    case 'transcribe':
      value = text(data.text, 'the transcript');
      break;
    case 'embed': {
      const vector = data.data?.[0]?.embedding;
      requireValue(
        Array.isArray(vector) && vector.length && vector.every(Number.isFinite),
        'Invalid embedding returned.',
      );
      value = vector;
      break;
    }
    case 'redact':
      value = text(data.masked, 'the masked response');
      requireValue(Array.isArray(data.entities), 'Missing redaction findings.');
      meta.matches = data.entities.length;
      if (config.requireMatch !== false) {
        requireValue(
          meta.matches > 0 && value !== body.text && !value.includes('@'),
          'Redaction could not be verified. Review the original locally.',
        );
      }
      break;
    case 'rerank': {
      const seen = new Set();
      requireValue(
        Array.isArray(data.results) && data.results.length > 0 && data.results.length <= body.top_n,
        'Invalid reranking result count.',
      );
      value = data.results.map((row) => {
        const index = row?.index;
        requireValue(
          Number.isInteger(index) &&
            index >= 0 &&
            index < body.documents.length &&
            !seen.has(index) &&
            Number.isFinite(row.relevance_score),
          'Invalid reranking index or score.',
        );
        seen.add(index);
        return { index, text: body.documents[index], score: row.relevance_score };
      });
      break;
    }
  }
  return { value, meta };
}

async function invoke(path, key, body, signal) {
  const res = await fetch(API + '/' + path, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const hints = {
      400: 'Check the input format and model settings.',
      401: 'Check the inference key.',
      402: 'Check the balance and spending limits.',
      403: 'Check key and workspace permissions.',
      404: 'Check the model and eligible routes.',
      413: 'Reduce the input size.',
      429: 'Wait before trying again.',
    };
    await res.body?.cancel();
    throw new FlowError(
      'Tokenlane (' + res.status + '). ' + (hints[res.status] || 'Check gateway availability.'),
    );
  }
  return res.json();
}

module.exports = function register(RED) {
  function Account(config) {
    RED.nodes.createNode(this, config);
  }
  RED.nodes.registerType('tokenlane-account', Account, { credentials: { apiKey: { type: 'password' } } });

  function processNode(node, config, operation) {
    RED.nodes.createNode(node, config);
    const account = RED.nodes.getNode(config.account);
    const pending = new Set();
    let closed = false;
    node.on('close', (removed, done) => {
      closed = true;
      for (const controller of pending) controller.abort();
      done();
    });
    node.on('input', async (msg, send, done) => {
      const controller = new AbortController();
      pending.add(controller);
      node.status({ fill: 'blue', shape: 'dot', text: 'processing' });
      let failed = false;
      try {
        const key = account?.credentials?.apiKey?.trim();
        requireValue(key && /^[!-~]+$/.test(key), 'Configure a Tokenlane inference key.');
        const body = request(config, operation, msg.payload);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
        const data = await invoke(endpoints[operation], key, body, signal);
        if (!closed) {
          const { value, meta } = result(config, operation, body, data);
          msg.payload = value;
          msg.tokenlane = meta;
          if (operation === 'decide') send(meta.needsReview ? [null, msg] : [msg, null]);
          else send(msg);
        }
        done();
      } catch (error) {
        if (closed) return done();
        failed = true;
        const reason =
          error instanceof FlowError
            ? error.message
            : error?.name === 'TimeoutError'
              ? 'Tokenlane timed out.'
              : 'Tokenlane request failed. Check connectivity and response format.';
        done(new Error(reason));
      } finally {
        pending.delete(controller);
        if (!closed && !pending.size)
          node.status(failed ? { fill: 'red', shape: 'ring', text: 'check error' } : {});
      }
    });
  }
  RED.nodes.registerType('tokenlane', function Tokenlane(config) {
    processNode(this, config, config.operation);
  });
  RED.nodes.registerType('tokenlane-decision', function Decision(config) {
    processNode(this, config, 'decide');
  });

  // One fixed, credential-free catalog request for all editors.
  let cached;
  let expires = 0;
  RED.httpAdmin.get('/tokenlane/models', RED.auth.needsPermission('flows.read'), async (req, res) => {
    try {
      if (!cached || Date.now() >= expires) {
        const response = await fetch(API + '/models?output_modalities=all', {
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error();
        const { data } = await response.json();
        if (!Array.isArray(data)) throw new Error();
        const rows = data.filter((m) => typeof m?.id === 'string' && Array.isArray(m.endpoints));
        cached = Object.fromEntries(
          Object.entries(endpoints).map(([op, path]) => [
            op,
            rows
              .filter((m) => m.endpoints.includes('/v1/' + path))
              .map((m) => ({ id: m.id, name: m.name || m.id })),
          ]),
        );
        expires = Date.now() + 300000;
      }
      res.json(cached);
    } catch {
      res.status(503).json({ error: 'Model discovery unavailable. Enter a model ID manually.' });
    }
  });
};
