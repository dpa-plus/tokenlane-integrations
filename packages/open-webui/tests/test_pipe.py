"""Contract tests. All network traffic is intercepted before it leaves the process."""

import asyncio
import json
import unittest
from unittest.mock import patch

import httpx
from starlette.responses import StreamingResponse

from tokenlane import Pipe

URL = "https://api.tokenlane.de/v1"
QUESTION = {"role": "user", "content": "Summarize the maintenance note."}
BASE = {"model": "workspace.deepseek/deepseek-v4.1-flash", "messages": [QUESTION]}
ANSWER = {"choices": [{"message": {"content": "Inspect the seal."}}]}


class PipeTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.pipe = Pipe()
        self.pipe.valves.API_KEY = "demo-workspace"
        self.calls = []
        self.reply = httpx.Response(200, json=ANSWER)

        async def handler(req):
            self.calls.append(req)
            if isinstance(self.reply, Exception):
                raise self.reply
            return self.reply

        client = httpx.AsyncClient
        replacement = patch(
            "tokenlane.httpx.AsyncClient",
            side_effect=lambda **kw: client(
                transport=httpx.MockTransport(handler), **kw
            ),
        )
        self.addCleanup(replacement.stop)
        replacement.start()

    async def test_only_chat_fields_and_matching_model_are_sent(self):
        body = dict(
            BASE,
            metadata={"files": ["private"]},
            user="operator",
            custom="ignore",
            provider={"allow_fallbacks": True},
            plugins=[{"id": "web"}],
            temperature=0,
            tools=[{"type": "function"}],
        )
        self.assertEqual(await self.pipe.pipe(body), ANSWER)
        (request,) = self.calls
        self.assertEqual(str(request.url), URL + "/chat/completions")
        self.assertEqual(request.headers["Authorization"], "Bearer demo-workspace")
        self.assertEqual(
            json.loads(request.content),
            {
                "model": "deepseek/deepseek-v4.1-flash",
                "messages": [QUESTION],
                "temperature": 0,
                "tools": body["tools"],
                "stream": False,
            },
        )
        self.assertEqual(body["model"], BASE["model"])

    async def test_personal_keys_never_fall_back_to_shared_key(self):
        self.pipe.valves.KEY_MODE = "individual"
        with self.assertRaisesRegex(ValueError, "personal"):
            await self.pipe.pipe(BASE, {"valves": Pipe.UserValves()})
        self.assertFalse(self.calls)
        await self.pipe.pipe(
            BASE, {"valves": Pipe.UserValves(API_KEY="personal-example")}
        )
        self.assertEqual(
            self.calls[0].headers["Authorization"], "Bearer personal-example"
        )

    async def test_manual_models_are_also_enforced_at_request_time(self):
        self.pipe.valves.MODELS = "my-org/test.v2, my-org/test.v2"
        self.assertEqual([x["id"] for x in await self.pipe.pipes()], ["my-org/test.v2"])
        with self.assertRaisesRegex(ValueError, "model"):
            await self.pipe.pipe(BASE)
        self.pipe.valves.MODELS = ""
        with self.assertRaisesRegex(ValueError, "model"):
            await self.pipe.pipe(BASE)
        self.assertFalse(self.calls)

    async def test_public_discovery_filters_and_reuses_only_chat_models(self):
        self.pipe.valves.MODELS = "*"
        self.reply = httpx.Response(
            200,
            json={
                "data": [
                    {
                        "id": "vendor/chat.1",
                        "name": "Chat",
                        "endpoints": ["/v1/chat/completions"],
                    },
                    {"id": "vendor/voice", "endpoints": ["/v1/audio/transcriptions"]},
                    {"id": "vendor/chat.1", "endpoints": ["/v1/chat/completions"]},
                    {"id": "incomplete"},
                    None,
                ]
            },
        )
        self.assertEqual(
            await self.pipe.pipes(), [{"id": "vendor/chat.1", "name": "Chat"}]
        )
        self.assertNotIn("authorization", self.calls[0].headers)
        self.reply = httpx.Response(200, json=ANSWER)
        await self.pipe.pipe(dict(BASE, model="tl.vendor/chat.1"))
        self.assertEqual([r.method for r in self.calls], ["GET", "POST"])
        self.assertEqual(json.loads(self.calls[1].content)["model"], "vendor/chat.1")

    async def test_admin_controls_override_input(self):
        self.pipe.valves = Pipe.Valves(
            API_KEY="workspace",
            SORT="latency",
            DISABLE_FALLBACKS=True,
            REQUIRE_ZDR=True,
            DENY_TRAINING=True,
            MASK_CONTACTS=True,
        )
        await self.pipe.pipe(dict(BASE, provider={"zdr": False}, plugins=[]))
        data = json.loads(self.calls[0].content)
        self.assertEqual(
            data["provider"],
            {
                "sort": "latency",
                "allow_fallbacks": False,
                "zdr": True,
                "data_collection": "deny",
            },
        )
        self.assertEqual(
            data["plugins"],
            [{"id": "pii-redact", "entities": ["email", "phone"], "restore": False}],
        )

    async def test_masking_never_retries_unmasked(self):
        self.pipe.valves.MASK_CONTACTS = True
        for extra in [
            {"tools": [{"type": "function"}]},
            {"response_format": {"type": "json_object"}},
            {"messages": [{"role": "user", "content": [{"type": "image_url"}]}]},
            {"messages": [{"role": "assistant", "tool_calls": [{}]}]},
        ]:
            with self.assertRaisesRegex(ValueError, "text"):
                await self.pipe.pipe(dict(BASE, **extra))
        self.assertFalse(self.calls)
        self.reply = httpx.Response(403, json={"error": {"message": "private"}})
        with self.assertRaisesRegex(RuntimeError, "403"):
            await self.pipe.pipe(BASE)
        self.assertEqual(len(self.calls), 1)

    async def test_errors_do_not_echo_keys_or_upstream_bodies(self):
        for response in [
            httpx.Response(401, text="private"),
            httpx.Response(429, text="private"),
            httpx.Response(307, headers={"Location": "https://example.invalid"}),
            httpx.Response(200, text="private"),
            httpx.Response(200, json={"error": {"message": "private"}}),
            httpx.ReadTimeout("private"),
        ]:
            self.reply = response
            with self.assertRaises(RuntimeError) as err:
                await self.pipe.pipe(BASE)
            self.assertNotIn("private", str(err.exception))
            self.assertNotIn("demo-workspace", str(err.exception))
        self.assertEqual(len(self.calls), 6)

    async def test_stream_keeps_tool_deltas_and_one_terminator(self):
        event = {
            "choices": [
                {
                    "delta": {
                        "tool_calls": [{"index": 0, "function": {"arguments": "{}"}}]
                    }
                }
            ]
        }
        raw = f": keepalive\r\n\r\ndata: {json.dumps(event)}\r\n\r\ndata: [DONE]\n\n"
        self.reply = httpx.Response(
            200, content=raw, headers={"content-type": "text/event-stream"}
        )
        res = await self.pipe.pipe(dict(BASE, stream=True))
        self.assertIsInstance(res, StreamingResponse)
        parts = [line async for line in res.body_iterator]
        self.assertEqual(len(parts), 2)
        self.assertEqual(json.loads(parts[0].removeprefix("data: ")), event)
        self.assertEqual(parts[-1], "data: [DONE]\n\n")

    async def test_partial_or_failed_stream_has_one_safe_error(self):
        for raw in [
            'data: {"error":{"message":"private"}}\n\n',
            "data: bad-private\n\n",
            'data: {"choices":[]}\n\n',
        ]:
            self.reply = httpx.Response(
                200, content=raw, headers={"content-type": "text/event-stream"}
            )
            res = await self.pipe.pipe(dict(BASE, stream=True))
            data = "".join([x async for x in res.body_iterator])
            self.assertNotIn("private", data)
            self.assertEqual(data.count('"error"'), 1)
            self.assertEqual(data.count("[DONE]"), 1)

    async def test_cancellation_closes_upstream(self):
        closed = asyncio.Event()

        class Stream(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b'data: {"choices":[]}\n\n'
                await asyncio.sleep(10)

            async def aclose(self):
                closed.set()

        self.reply = httpx.Response(
            200, stream=Stream(), headers={"content-type": "text/event-stream"}
        )
        response = await self.pipe.pipe(dict(BASE, stream=True))
        await anext(response.body_iterator)
        await response.body_iterator.aclose()
        self.assertTrue(closed.is_set())
