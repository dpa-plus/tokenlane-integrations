"""
title: Tokenlane
author: Tokenlane
author_url: https://tokenlane.de
git_url: https://github.com/dpa-plus/tokenlane-integrations
description: Chat models with a shared or individual inference key, routing controls and optional contact masking.
version: 0.1.0
license: MIT
"""

import json
import time
from typing import Literal

import httpx
from pydantic import BaseModel, Field
from starlette.responses import StreamingResponse

_API = "https://api.tokenlane.de/v1"
_PASSWORD = {"input": {"type": "password"}}
_CHAT_FIELDS = (
    "messages",
    "temperature",
    "top_p",
    "max_tokens",
    "max_completion_tokens",
    "frequency_penalty",
    "presence_penalty",
    "seed",
    "stop",
    "response_format",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
    "reasoning_effort",
    "logprobs",
    "top_logprobs",
)


class _GatewayError(RuntimeError):
    """An error safe to display in Open WebUI."""


def _check(response):
    if response.is_success:
        return
    hint = {
        400: "Check model support for the requested parameters.",
        401: "Check the inference key.",
        402: "Check the workspace balance and spending limits.",
        403: "Check workspace and key permissions.",
        404: "Check the model and routing restrictions.",
        429: "Wait before trying again.",
    }.get(response.status_code, "Check the gateway status.")
    raise _GatewayError(f"Tokenlane ({response.status_code}). {hint}")


def _completion(data):
    if (
        not isinstance(data, dict)
        or not isinstance(data.get("choices"), list)
        or "error" in data
    ):
        raise _GatewayError("Tokenlane returned an invalid completion.")
    return data


def _text_only(messages):
    for message in messages:
        if (
            not isinstance(message, dict)
            or message.get("role") not in {"system", "user", "assistant"}
            or message.get("tool_calls")
        ):
            return False
        content = message.get("content")
        if isinstance(content, str):
            continue
        if (
            not isinstance(content, list)
            or not content
            or not all(
                isinstance(part, dict)
                and part.get("type") == "text"
                and isinstance(part.get("text"), str)
                for part in content
            )
        ):
            return False
    return True


class Pipe:
    class Valves(BaseModel):
        KEY_MODE: Literal["shared", "individual"] = Field(
            "shared",
            description="Shared bills one workspace key. Individual requires each user to set a personal key.",
            json_schema_extra={
                "input": {"type": "select", "options": ["shared", "individual"]}
            },
        )
        API_KEY: str = Field(
            "",
            description="Shared inference key. Leave blank in individual mode.",
            json_schema_extra=_PASSWORD,
            repr=False,
        )
        MODELS: str = Field(
            "tokenlane/allround, deepseek/deepseek-v4.1-flash",
            description="Comma-separated model IDs, or * for all public chat models. Apply access rules in Tokenlane.",
        )
        SORT: Literal["auto", "price", "latency", "throughput"] = Field(
            "auto",
            description="Prefer the default route, lowest price, shortest time to first token or fastest output.",
            json_schema_extra={
                "input": {
                    "type": "select",
                    "options": ["auto", "price", "latency", "throughput"],
                }
            },
        )
        DISABLE_FALLBACKS: bool = Field(
            False, description="Do not try another provider if the first route fails."
        )
        REQUIRE_ZDR: bool = Field(
            False,
            description="Require zero data retention at the inference provider. This does not control chat history.",
        )
        DENY_TRAINING: bool = Field(
            False, description="Exclude providers that use request data for training."
        )
        MASK_CONTACTS: bool = Field(
            False,
            description="Text only. A billed detector sees the text and masks detected emails and phone numbers. Disable tools and attachments.",
        )

    class UserValves(BaseModel):
        API_KEY: str = Field(
            "",
            description="Your personal Tokenlane inference key. Used only in individual mode.",
            json_schema_extra=_PASSWORD,
            repr=False,
        )

    def __init__(self):
        self.valves = self.Valves()
        self.name = "Tokenlane · "
        self._catalog = {}
        self._expires = 0

    async def _models(self, configured):
        if configured.strip() != "*":
            ids = [part.strip() for part in configured.split(",") if part.strip()]
            if "*" in ids:
                raise ValueError("Use * alone or supply comma-separated model IDs.")
            return {model: model for model in ids}
        if time.monotonic() >= self._expires:
            # Manifold discovery is global. Never expose a user's private catalog to other users.
            try:
                async with httpx.AsyncClient(timeout=10) as client:
                    response = await client.get(_API + "/models")
                    _check(response)
                    data = response.json()
                if not isinstance(data, dict) or not isinstance(data.get("data"), list):
                    raise TypeError
            except (httpx.HTTPError, ValueError, TypeError):
                raise _GatewayError(
                    "Could not load Tokenlane models. Set explicit IDs in Valves or retry."
                ) from None
            models = {}
            for row in data["data"]:
                if not isinstance(row, dict) or not isinstance(
                    row.get("endpoints"), list
                ):
                    continue
                model = row.get("id")
                if (
                    isinstance(model, str)
                    and model.strip()
                    and "/v1/chat/completions" in row["endpoints"]
                ):
                    models.setdefault(model, row.get("name") or model)
            self._catalog = models
            self._expires = time.monotonic() + 300
        return self._catalog

    async def pipes(self):
        return [
            {"id": key, "name": label}
            for key, label in (await self._models(self.valves.MODELS)).items()
        ]

    async def pipe(self, body: dict, __user__: dict | None = None):
        settings = self.valves
        if settings.KEY_MODE == "individual":
            key = getattr((__user__ or {}).get("valves"), "API_KEY", "").strip()
            if not key:
                raise ValueError(
                    "Set your personal Tokenlane inference key in User Valves."
                )
        else:
            key = settings.API_KEY.strip()
            if not key:
                raise ValueError("Set a shared Tokenlane inference key in Valves.")
        if not key.isascii() or not key.isprintable() or " " in key:
            raise ValueError("Check the Tokenlane inference key format.")
        # Open WebUI prefixes the submodel with the function ID. Version strings can contain dots.
        model = str(body.get("model", "")).partition(".")[2]
        if model not in await self._models(settings.MODELS):
            raise ValueError("Select an enabled Tokenlane model.")
        payload = {
            field: body[field] for field in _CHAT_FIELDS if body.get(field) is not None
        }
        payload.update(model=model, stream=body.get("stream") is True)
        if not isinstance(payload.get("messages"), list) or not payload["messages"]:
            raise ValueError("Provide at least one chat message.")
        policy = {}
        if settings.SORT != "auto":
            policy["sort"] = settings.SORT
        if settings.DISABLE_FALLBACKS:
            policy["allow_fallbacks"] = False
        if settings.REQUIRE_ZDR:
            policy["zdr"] = True
        if settings.DENY_TRAINING:
            policy["data_collection"] = "deny"
        if policy:
            payload["provider"] = policy
        if settings.MASK_CONTACTS:
            if (
                payload.get("tools")
                or payload.get("response_format")
                or not _text_only(payload["messages"])
            ):
                raise ValueError(
                    "Contact masking requires text chat. Disable tools, files and structured output."
                )
            for name in ("tools", "tool_choice", "parallel_tool_calls"):
                payload.pop(name, None)
            payload["plugins"] = [
                {"id": "pii-redact", "entities": ["email", "phone"], "restore": False}
            ]

        headers = {"Authorization": f"Bearer {key}"}
        if payload["stream"]:
            # Preserve native tool deltas and avoid a second stop marker from the host.
            return StreamingResponse(
                self._stream(headers, payload), media_type="text/event-stream"
            )
        try:
            async with httpx.AsyncClient(timeout=120) as client:
                response = await client.post(
                    _API + "/chat/completions", headers=headers, json=payload
                )
                _check(response)
                return _completion(response.json())
        except httpx.HTTPError:
            raise _GatewayError("Tokenlane connection failed or timed out.") from None
        except ValueError:
            raise _GatewayError("Tokenlane returned invalid JSON.") from None

    async def _stream(self, headers, payload):
        try:
            async with (
                httpx.AsyncClient(timeout=120) as client,
                client.stream(
                    "POST", _API + "/chat/completions", headers=headers, json=payload
                ) as response,
            ):
                _check(response)
                async for line in response.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    value = line[5:].strip()
                    if value == "[DONE]":
                        yield "data: [DONE]\n\n"
                        return
                    chunk = _completion(json.loads(value))
                    yield "data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n"
                raise _GatewayError("Tokenlane stream ended before completion.")
        except (httpx.HTTPError, ValueError, RuntimeError) as exc:
            detail = (
                str(exc)
                if isinstance(exc, _GatewayError)
                else "Tokenlane stream interrupted."
            )
            yield "data: " + json.dumps({"error": {"detail": detail}}) + "\n\n"
            yield "data: [DONE]\n\n"
