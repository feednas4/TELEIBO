from __future__ import annotations

import re
from collections import Counter

import httpx

from .config import settings

SYSTEM_PROMPT = (
    "You are TELEIBO AI, the built-in assistant of the TELEIBO messenger. "
    "You are precise, warm and practical. Always answer in the language of the user "
    "unless explicitly asked to translate. Use short paragraphs and lists when helpful. "
    "Never invent facts about the user. Do not mention being a language model."
)

LANGUAGES = {
    "ru": "Russian", "en": "English", "uz": "Uzbek", "de": "German", "fr": "French",
    "es": "Spanish", "tr": "Turkish", "ar": "Arabic", "zh": "Chinese", "ja": "Japanese",
    "ko": "Korean", "it": "Italian", "pt": "Portuguese", "hi": "Hindi", "kk": "Kazakh",
}

ACTION_PROMPTS = {
    "translate": (
        "Translate the text below into {language}. Preserve formatting, emoji and tone. "
        "Return only the translation, without comments."
    ),
    "summarize": (
        "Summarize the conversation below. Give the key points, decisions and any action "
        "items as a compact bullet list. Write in the language of the conversation."
    ),
    "fix": (
        "Correct spelling, grammar and punctuation in the text below. Keep the original "
        "meaning, tone and language. Return only the corrected text."
    ),
    "compose": (
        "Write a message based on the instruction below. Make it natural and ready to send. "
        "Return only the message."
    ),
    "explain": (
        "Explain the topic below clearly and simply. Use a short definition, a practical "
        "example and a compact summary. Answer in the language of the text."
    ),
    "ask": "Answer the user's request helpfully and concisely.",
}


class AIUnavailable(Exception):
    pass


def provider_info() -> dict:
    if settings.ai_api_key:
        return {"mode": "cloud", "provider": "OpenAI-compatible", "model": settings.ai_model}
    if settings.ai_free_provider:
        return {
            "mode": "cloud-free",
            "provider": "Pollinations (free tier)",
            "model": settings.ai_model,
            "notice": "AI requests may be processed by a third-party provider.",
        }
    return {"mode": "offline", "provider": "Local fallback", "model": "teleibo-local"}


async def _post_completion(messages: list[dict], max_tokens: int, temperature: float) -> str:
    headers = {"Content-Type": "application/json"}
    if settings.ai_api_key:
        headers["Authorization"] = f"Bearer {settings.ai_api_key}"
        url = settings.ai_base_url.rstrip("/")
        if not url.endswith("/chat/completions"):
            url += "/chat/completions"
    else:
        url = settings.ai_base_url
    body = {
        "model": settings.ai_model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "referrer": "teleibo",
    }
    timeout = httpx.Timeout(settings.ai_timeout, connect=10.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.post(url, json=body, headers=headers)
        if resp.status_code >= 400:
            raise AIUnavailable(f"provider_status_{resp.status_code}")
        data = resp.json()
    try:
        content = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        raise AIUnavailable("bad_provider_response")
    if isinstance(content, list):
        content = "".join(part.get("text", "") for part in content if isinstance(part, dict))
    content = (content or "").strip()
    if not content:
        raise AIUnavailable("empty_provider_response")
    return content


async def complete(messages: list[dict], max_tokens: int = 700, temperature: float = 0.6) -> tuple[str, str]:
    """Returns (text, mode). Raises AIUnavailable if every provider failed."""
    if settings.ai_api_key or settings.ai_free_provider:
        try:
            return await _post_completion(messages, max_tokens, temperature), provider_info()["mode"]
        except Exception:
            pass
    raise AIUnavailable("all_providers_failed")


async def assist(action: str, text: str, target_language: str = "ru") -> dict:
    action = action if action in ACTION_PROMPTS else "ask"
    text = (text or "").strip()[:12000]
    if not text:
        return {"text": "", "mode": "local", "action": action}
    language = LANGUAGES.get(target_language, target_language or "Russian")
    prompt = ACTION_PROMPTS[action].format(language=language)
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "system", "content": prompt},
        {"role": "user", "content": text},
    ]
    try:
        answer, mode = await complete(messages, max_tokens=900, temperature=0.5)
        return {"text": answer, "mode": mode, "action": action}
    except AIUnavailable:
        return {
            "text": _local_fallback(action, text, language),
            "mode": "offline",
            "action": action,
        }


async def chat_reply(history: list[dict], user_language: str = "ru") -> dict:
    """history: [{"role": "user"|"assistant", "content": str}]"""
    messages = [{"role": "system", "content": SYSTEM_PROMPT}]
    if user_language:
        messages.append({
            "role": "system",
            "content": f"The user's interface language is {LANGUAGES.get(user_language, user_language)}.",
        })
    messages.extend(history[-20:])
    try:
        answer, mode = await complete(messages, max_tokens=900, temperature=0.7)
        return {"text": answer, "mode": mode}
    except AIUnavailable:
        return {
            "text": _offline_chat_answer(history),
            "mode": "offline",
        }


def _split_sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[.!?…])\s+|\n+", text.strip())
    return [p.strip() for p in parts if len(p.strip()) > 3]


def _local_summary(text: str) -> str:
    sentences = _split_sentences(text)
    if len(sentences) <= 4:
        return text.strip()
    words = re.findall(r"[\w\u0400-\u04FF]{4,}", text.lower())
    freq = Counter(words)
    scored = []
    for idx, sentence in enumerate(sentences):
        tokens = re.findall(r"[\w\u0400-\u04FF]{4,}", sentence.lower())
        score = sum(freq[t] for t in tokens) / (len(tokens) or 1)
        scored.append((score, idx, sentence))
    top = sorted(scored, reverse=True)[:4]
    chosen = sorted(top, key=lambda item: item[1])
    return "\n".join(f"• {item[2]}" for item in chosen)


_TYPOS = {
    "превет": "привет", "привт": "привет", "здраствуй": "здравствуй",
    "здраствуйте": "здравствуйте", "спасиба": "спасибо", "пожалуста": "пожалуйста",
    "севодня": "сегодня", "завтро": "завтра", "телеграм": "Telegram",
    "тилебо": "TELEIBO", "канешно": "конечно", "вообщем": "вообще",
    "чтото": "что-то", "както": "как-то", "немогу": "не могу",
}


def _local_fix(text: str) -> str:
    fixed = text.strip()
    for wrong, right in _TYPOS.items():
        fixed = re.sub(rf"\b{wrong}\b", right, fixed, flags=re.IGNORECASE)
    fixed = re.sub(r"[ \t]{2,}", " ", fixed)
    fixed = re.sub(r"\s+([,.!?;:])", r"\1", fixed)
    sentences = re.split(r"(?<=[.!?])\s+", fixed)
    out = []
    for sentence in sentences:
        if not sentence:
            continue
        sentence = sentence[0].upper() + sentence[1:]
        out.append(sentence)
    fixed = " ".join(out)
    if fixed and fixed[-1] not in ".!?…:;\"')":
        fixed += "."
    return fixed


def _local_translate(text: str, language: str) -> str:
    phrases = {
        "hello": "Привет", "hi": "Привет", "thank you": "Спасибо", "thanks": "Спасибо",
        "good morning": "Доброе утро", "good night": "Доброй ночи", "how are you": "Как дела?",
        "привет": "Hello", "спасибо": "Thank you", "доброе утро": "Good morning",
        "как дела": "How are you?", "до встречи": "See you", "пока": "Bye",
    }
    lowered = text.strip().lower()
    if lowered in phrases:
        return phrases[lowered]
    return (
        f"Перевод на {language} недоступен: облачный AI-провайдер сейчас недоступен. "
        "Текст сохранён без изменений:\n\n" + text
    )


def _local_fallback(action: str, text: str, language: str) -> str:
    if action == "summarize":
        return _local_summary(text)
    if action == "fix":
        return _local_fix(text)
    if action == "translate":
        return _local_translate(text, language)
    if action == "compose":
        return _local_fix(text)
    if action == "explain":
        return (
            "Коротко:\n" + _local_summary(text) +
            "\n\nПолное объяснение станет доступно, когда облачный AI-провайдер снова будет онлайн."
        )
    return (
        "Сейчас TELEIBO AI работает в офлайн-режиме: облачный провайдер недоступен. "
        "Я всё равно могу сделать краткое содержание, исправить текст или помочь сформулировать сообщение. "
        "Попробуйте одну из этих команд."
    )


def _offline_chat_answer(history: list[dict]) -> str:
    last = ""
    for item in reversed(history):
        if item.get("role") == "user":
            last = item.get("content", "")
            break
    if not last:
        return "Я TELEIBO AI. Чем помочь?"
    return (
        "Облачный AI-провайдер сейчас недоступен, поэтому я работаю в офлайн-режиме.\n\n"
        "Вот краткое содержание вашего сообщения:\n" + _local_summary(last) +
        "\n\nПопробуйте позже — или подключите свой AI-ключ в настройках сервера."
    )
