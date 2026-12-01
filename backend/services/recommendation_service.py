from __future__ import annotations

import json
import re

from openai import OpenAI

from config import Config


class RecommendationError(RuntimeError):
    pass


def _json_object(text: str) -> dict:
    text = text.strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE)
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end == -1:
        raise RecommendationError("The recommendation service returned an invalid result.")
    try:
        data = json.loads(text[start : end + 1])
    except json.JSONDecodeError as exc:
        raise RecommendationError("The recommendation service returned an invalid result.") from exc
    if not isinstance(data, dict):
        raise RecommendationError("The recommendation service returned an invalid result.")
    return data


def _clean(value: object, limit: int) -> str:
    if value is None:
        return ""
    val_str = str(value)
    return re.sub(r"\s+", " ", val_str).strip()[:limit]


def _format_match_score(value: object) -> str:
    if value is None or value == "":
        return "96% Match"
    if isinstance(value, (int, float)):
        num = float(value)
        if num <= 10:
            return f"{int(num * 10)}% Match"
        return f"{int(num)}% Match"
    s = str(value).strip()
    if s.endswith("%") or "match" in s.lower():
        return s if "match" in s.lower() else f"{s} Match"
    try:
        num = float(s)
        if num <= 10:
            return f"{int(num * 10)}% Match"
        return f"{int(num)}% Match"
    except ValueError:
        return f"{s} Match"


def _validate(data: dict) -> dict[str, Any]:
    recommendations = data.get("recommendations") or data.get("movies") or data.get("picks") or data.get("results")
    if not isinstance(recommendations, list) or len(recommendations) == 0:
        raise RecommendationError("The recommendation service returned an invalid result.")
    validated = []
    for item in recommendations[:3]:
        if not isinstance(item, dict):
            continue
        title = _clean(item.get("title") or item.get("name"), 120)
        reason = _clean(
            item.get("reason")
            or item.get("why")
            or item.get("description")
            or item.get("explanation")
            or item.get("note"),
            260,
        )
        if not title:
            continue
        raw_score = item.get("match_score") or item.get("score")
        result = {
            "title": title,
            "year": _clean(item.get("year") or item.get("release_year"), 20) or "Unknown",
            "genre": _clean(item.get("genre") or item.get("genres"), 80) or "Cinema",
            "language": _clean(item.get("language"), 80) or "English",
            "match_score": _format_match_score(raw_score),
            "reason": reason or "Acclaimed film strongly matching your cinema taste.",
        }
        validated.append(result)

    if len(validated) < 3:
        raise RecommendationError("The recommendation service returned fewer than 3 recommendations.")

    taste_summary = _clean(data.get("taste_summary") or data.get("summary") or data.get("analysis"), 320)
    return {"taste_summary": taste_summary, "recommendations": validated}


def _catalog_fallback_recommendations(preferences: dict[str, Any]) -> dict[str, Any]:
    """Catalog similarity taste matcher when external AI API is rate-limited or unavailable."""
    from services.movie_service import list_movies
    all_movies = list_movies(limit=100)
    selected_raw = preferences.get("selected_movies") or []
    selected_set = {m.lower().strip() for m in selected_raw if m}
    watch_history_raw = preferences.get("watch_history") or []
    watch_history_set = {m.lower().strip() for m in watch_history_raw if m}
    watched_genres_raw = preferences.get("watch_history_genres") or []
    preferred_genre = (preferences.get("genre") or "").lower().strip()
    preferred_lang = (preferences.get("language") or "").lower().strip()

    liked_genres = set(g.lower() for g in watched_genres_raw if g)
    liked_directors = set()
    for m in all_movies:
        title_lower = m.get("title", "").lower().strip()
        if title_lower in selected_set or title_lower in watch_history_set:
            liked_genres.update(g.lower() for g in m.get("genres", []))
            if m.get("director"):
                liked_directors.add(m.get("director", "").lower())

    if preferred_genre and preferred_genre != "any":
        liked_genres.add(preferred_genre)

    scored = []
    for m in all_movies:
        title = m.get("title", "")
        title_clean = title.lower().strip()
        if title_clean in selected_set or title_clean in watch_history_set:
            continue
        score = 0
        reasons = []

        m_genres = [g.lower() for g in m.get("genres", [])]
        overlap = set(m_genres).intersection(liked_genres)
        if overlap:
            score += len(overlap) * 3
            reasons.append(f"matches your favorite {', '.join(list(overlap)[:2]).title()} genre")

        if m.get("director") and m.get("director", "").lower() in liked_directors:
            score += 4
            reasons.append(f"directed by {m.get('director')}")

        if preferred_lang and preferred_lang != "any" and preferred_lang in m.get("language", "").lower():
            score += 2

        rating = m.get("rating") or 7.0
        score += float(rating) * 0.5

        scored.append((score, m, reasons))

    scored.sort(key=lambda x: x[0], reverse=True)
    top_picks = scored[:3] if scored else []

    recommendations = []
    for score, m, reasons in top_picks:
        pct = min(99, max(84, int(78 + score * 2.2)))
        reason_text = (
            f"Recommended based on your watch history: {', '.join(reasons)} with a {m.get('rating', '8.0')} IMDb rating."
            if reasons
            else f"Acclaimed {', '.join(m.get('genres', ['movie'])[:2])} film matching your viewing habits."
        )
        recommendations.append({
            "title": m.get("title", "Movie"),
            "year": m.get("year", "Unknown"),
            "genre": ", ".join(m.get("genres", ["Drama"])[:2]),
            "language": m.get("language", "English"),
            "match_score": f"{pct}% Match",
            "reason": reason_text,
        })

    if len(recommendations) < 3:
        defaults = [
            {"title": "Interstellar", "year": "2014", "genre": "Sci-Fi, Drama", "language": "English", "match_score": "98% Match", "reason": "Celebrated epic exploring deep human connection and cosmic wonder."},
            {"title": "Inception", "year": "2010", "genre": "Sci-Fi, Action", "language": "English", "match_score": "96% Match", "reason": "Masterpiece with mind-bending architecture, emotional depth, and high stakes."},
            {"title": "The Dark Knight", "year": "2008", "genre": "Action, Crime", "language": "English", "match_score": "95% Match", "reason": "Critically acclaimed cinema triumph with iconic tension and character psychology."},
        ]
        for d in defaults:
            if len(recommendations) < 3 and not any(r["title"].lower() == d["title"].lower() for r in recommendations):
                recommendations.append(d)

    if watched_genres_raw:
        summary_text = f"Based on your watch history dominated by {', '.join(watched_genres_raw[:3])}, you enjoy compelling narratives with great storytelling momentum and high production craft."
    elif selected_raw:
        summary_text = (
            f"Based on your appreciation of {', '.join(selected_raw[:3])}, you love immersive stories "
            f"with sharp emotional stakes, compelling character journeys, and acclaimed cinematic direction."
        )
    else:
        summary_text = "Based on your preferences, these top-rated cinema masterworks deliver outstanding storytelling and memorable depth."

    return {"taste_summary": summary_text, "recommendations": recommendations}


def get_recommendations(preferences: dict[str, Any]) -> dict[str, Any]:
    if not Config.OPENROUTER_API_KEY or not Config.OPENROUTER_MODEL:
        return _catalog_fallback_recommendations(preferences)

    selected_movies = preferences.get("selected_movies") or []
    watch_history = preferences.get("watch_history") or []
    watch_history_genres = preferences.get("watch_history_genres") or []

    context_lines = []
    if watch_history:
        context_lines.append(f"User's Watch History (titles they have watched): {', '.join(watch_history[:12])}.")
    if watch_history_genres:
        context_lines.append(f"Top Genres from User's Watch History: {', '.join(watch_history_genres[:6])}.")
    if selected_movies:
        context_lines.append(f"Specific movies user loves and selected: {', '.join(selected_movies)}.")

    if not context_lines:
        context_str = "The user has not logged past movies or genres yet."
    else:
        context_str = "\n".join(context_lines)

    prompt = f"""You are an elite cinema taste-matcher and movie recommendation assistant.
Your goal is to suggest movies or TV series tailored to the user's Watch History, favorite genres, and cinematic taste.

{context_str}

User Preferences:
- Mood: {preferences.get('mood', 'Any')}
- Preferred Genre Focus: {preferences.get('genre', 'Match my watch history genres')}
- Preferred Language: {preferences.get('language', 'Any')}
- Custom Notes: {preferences.get('request', 'None')}

Task:
1. Provide a 1-sentence 'taste_summary' analyzing their taste based on the genres and titles in their watch history.
2. Recommend exactly three real movies or TV series that cater to the genres they watch most often. Do not recommend titles they have already watched.
3. For each recommendation, explain how it connects to the genres and titles in their watch history (under 30 words).

Return ONLY valid JSON in this exact structure:
{{
  "taste_summary": "1 sentence analyzing what makes them love movies based on their watch history genres.",
  "recommendations": [
    {{
      "title": "Movie or Series title",
      "year": "Release year",
      "genre": "Main genres",
      "language": "Main language",
      "match_score": "98% Match",
      "reason": "Specific reason connecting this movie to their watch history genres (under 30 words)."
    }}
  ]
}}

Rules: exactly 3 recommendations; real movies/series only; each reason under 30 words; no markdown outside JSON."""

    try:
        client = OpenAI(base_url="https://openrouter.ai/api/v1", api_key=Config.OPENROUTER_API_KEY)
        response = client.chat.completions.create(
            model=Config.OPENROUTER_MODEL,
            messages=[{"role": "user", "content": prompt}],
            temperature=0.4,
            max_tokens=1500,
            response_format={"type": "json_object"},
            extra_headers={"HTTP-Referer": Config.APP_URL, "X-Title": Config.APP_NAME},
            timeout=Config.AI_TIMEOUT_SECONDS,
        )
        content = response.choices[0].message.content or ""
        return _validate(_json_object(content))
    except Exception as exc:
        import traceback
        traceback.print_exc()
        print(f"[recommendation_service] OpenRouter notice: {exc}. Content was: {repr(content if 'content' in locals() else None)}. Using smart catalog matching.", flush=True)
        return _catalog_fallback_recommendations(preferences)
