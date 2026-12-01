from __future__ import annotations

import re
import time
from urllib.parse import quote

import requests
from bs4 import BeautifulSoup


WIKIPEDIA_API = "https://en.wikipedia.org/w/api.php"
HEADERS = {
    "User-Agent": "CineSuggestMovieApp/2.5 (https://github.com/Strata56/Cinepass; contact@cinesuggest.app)",
    "Accept": "application/json",
}
CITATION_PATTERN = re.compile(r"\[\s*(?:\d+|[a-z]+)\s*\]", re.IGNORECASE)
LANGUAGE_NAMES = (
    "English", "Hindi", "Telugu", "Tamil", "Malayalam", "Kannada", "Marathi",
    "Bengali", "Punjabi", "Gujarati", "Urdu", "Spanish", "French", "German",
    "Italian", "Japanese", "Korean", "Mandarin", "Cantonese", "Arabic",
)
GENRE_PATTERNS = (
    ("Science Fiction", r"\b(?:science[ -]fiction|sci-fi)\b"),
    ("Action", r"\baction\b"),
    ("Adventure", r"\badventure\b"),
    ("Comedy", r"\bcomed(?:y|ic)\b"),
    ("Drama", r"\bdrama(?:tic)?\b"),
    ("Romance", r"\bromance|romantic\b"),
    ("Fantasy", r"\bfantasy\b"),
    ("Thriller", r"\bthriller\b"),
    ("Horror", r"\bhorror\b"),
    ("Animation", r"\banimat(?:ed|ion)\b"),
    ("Family", r"\bfamily film\b"),
    ("Crime", r"\bcrime\b"),
    ("Biography", r"\bbiograph(?:y|ical)\b"),
    ("Musical", r"\bmusical\b"),
    ("Sport", r"\bsports? film\b"),
)


class ScraperError(RuntimeError):
    pass


class NotAMovieOrSeriesError(ValueError):
    """Raised when a search query resolves to an actor, director, or person instead of a movie or TV series."""
    pass


def _is_person_or_actor(soup: BeautifulSoup, table) -> bool:
    """Detect if a Wikipedia page or infobox is about an actor, filmmaker, or person rather than a movie or TV series."""
    if table:
        classes = " ".join(table.get("class", []))
        if any(c in classes for c in ("biography", "vcard", "person")):
            return True

        row_headers = {row.find("th").get_text(" ", strip=True).casefold() for row in table.find_all("tr") if row.find("th")}
        biography_headers = {"born", "occupation", "years active", "spouse", "partner(s)", "children", "relatives", "alma mater", "birth name", "education"}
        if len(row_headers.intersection(biography_headers)) >= 2:
            return True

    lead_p = soup.select_one(".mw-parser-output > p:not(.mw-empty-elt)")
    if lead_p:
        lead_text = lead_p.get_text(" ").casefold()
        if re.search(
            r"\bis an? (?:[a-z]+ )?(?:actor|actress|comedian|singer|filmmaker|screenwriter|model|celebrity|politician|author|artist)\b",
            lead_text,
        ):
            if not any(indicator in lead_text for indicator in ("is a movie", "is a film", "is a television series", "is a tv series", "is an animated series")):
                return True

    return False


def _clean(value: str) -> str:
    value = CITATION_PATTERN.sub("", value or "")
    value = re.sub(r"\s+([,.;:!?])", r"\1", value)
    value = re.sub(r"\(\s+", "(", value)
    value = re.sub(r"\s+\)", ")", value)
    return re.sub(r"\s+", " ", value).strip()


def _first_year(value: str) -> str:
    match = re.search(r"\b(18|19|20)\d{2}\b", value or "")
    return match.group(0) if match else "Not available"


def _table_value(table, labels: tuple[str, ...]) -> str:
    for row in table.find_all("tr"):
        heading, cell = row.find("th"), row.find("td")
        if heading and cell and _clean(heading.get_text(" ", strip=True)).casefold() in labels:
            for reference in cell.select("sup.reference"):
                reference.decompose()
            return _clean(cell.get_text(" ", strip=True))
    return "Not available"


def _table_list(table, labels: tuple[str, ...], limit: int = 5) -> list[str]:
    for row in table.find_all("tr"):
        heading, cell = row.find("th"), row.find("td")
        if heading and cell and _clean(heading.get_text(" ", strip=True)).casefold() in labels:
            values = [_clean(link.get_text(" ", strip=True)) for link in cell.find_all("a")]
            values = list(dict.fromkeys(value for value in values if value and not value.startswith("[")))
            return values[:limit] or ["Not available"]
    return ["Not available"]


def _language_value(table) -> str:
    labels = ("language", "languages", "original language")
    linked = _table_list(table, labels, limit=8)
    if linked != ["Not available"]:
        return ", ".join(linked)
    return _normalize_languages(_table_value(table, labels))


def _normalize_languages(value: str) -> str:
    value = _clean(value)
    if not value or value == "Not available":
        return "Not available"
    found = [name for name in LANGUAGE_NAMES if re.search(rf"\b{re.escape(name)}\b", value, re.IGNORECASE)]
    return ", ".join(dict.fromkeys(found)) if found else value


def _normalize_duration(value: str) -> str:
    value = _clean(value)
    return re.sub(r"(?<=\))\s+(?=\d+\s*(?:minutes?|hours?)\b)", "; ", value, flags=re.IGNORECASE)


def _infer_genres(description: str) -> list[str]:
    return [name for name, pattern in GENRE_PATTERNS if re.search(pattern, description, re.IGNORECASE)][:4]


def _description(soup: BeautifulSoup) -> str:
    content = soup.select_one(".mw-parser-output") or soup
    paragraphs = []
    for paragraph in content.find_all("p", recursive=False):
        for reference in paragraph.select("sup.reference"):
            reference.decompose()
        text = _clean(paragraph.get_text(" ", strip=True))
        if len(text) > 80:
            paragraphs.append(text)
        if len(" ".join(paragraphs)) >= 500:
            break
    return (" ".join(paragraphs)[:700]) or "Not available"


def _find_page_title(query: str, timeout: int) -> str | None:
    query_clean = query.strip()
    query_key = query_clean.casefold()
    search_terms = [f'"{query_clean}" film', f"{query_clean} film", query_clean]

    for term in search_terms:
        try:
            response = requests.get(
                WIKIPEDIA_API,
                params={"action": "query", "list": "search", "srsearch": term, "format": "json", "srlimit": 10},
                headers=HEADERS,
                timeout=timeout,
            )
            if not response.ok:
                continue
            results = response.json().get("query", {}).get("search", [])
            if not results:
                continue

            def relevance(item: dict) -> tuple[int, int]:
                title = item.get("title", "").casefold()
                snippet = BeautifulSoup(item.get("snippet", ""), "html.parser").get_text(" ").casefold()
                score = 0
                # Disqualify franchise, list, or character articles
                if any(bad in title for bad in ("in film", "filmography", "list of", "character", "soundtrack", "discography")):
                    score -= 80
                # Exact match with (film) or (YYYY film) e.g. "Titanic (1997 film)" or "Gladiator (2000 film)"
                if title == f"{query_key} (film)" or re.match(rf"^{re.escape(query_key)}\s*\(\d{{4}}\s+film\)$", title):
                    score += 150
                # Exact match on bare title
                elif title == query_key:
                    score += 120
                elif title.startswith(f"{query_key} (") and "film" in title:
                    score += 100
                elif query_key in title:
                    score += 40

                # Penalize sequels when user didn't ask for a sequel
                if (f"{query_key} ii" in title or f"{query_key} 2" in title) and not ("ii" in query_key or "2" in query_key):
                    score -= 60

                if "film" in snippet or "directed by" in snippet or "starring" in snippet:
                    score += 25
                return score, -len(title)

            best = max(results, key=relevance)
            if relevance(best)[0] > 0:
                return best.get("title")
        except Exception:
            continue

    return None


def fetch_movie_poster(query: str, timeout: int = 12) -> tuple[str, str]:
    """Return a Wikipedia thumbnail and source URL for a movie title."""
    try:
        title = _find_page_title(query, timeout)
        if not title:
            return "", ""
        time.sleep(0.45)
        response = requests.get(
            WIKIPEDIA_API,
            params={
                "action": "query", "titles": title, "prop": "pageimages",
                "piprop": "thumbnail|original", "pithumbsize": 700, "format": "json",
            },
            headers=HEADERS,
            timeout=timeout,
        )
        response.raise_for_status()
        pages = response.json().get("query", {}).get("pages", {})
        page = next(iter(pages.values()), {})
        poster_url = page.get("thumbnail", {}).get("source") or page.get("original", {}).get("source") or ""
        if not poster_url:
            time.sleep(0.45)
            article = requests.get(
                WIKIPEDIA_API,
                params={"action": "parse", "page": title, "prop": "text", "format": "json"},
                headers=HEADERS,
                timeout=timeout,
            )
            article.raise_for_status()
            html = article.json().get("parse", {}).get("text", {}).get("*", "")
            image = BeautifulSoup(html, "html.parser").select_one("table.infobox img")
            poster_url = image.get("src", "") if image else ""
            if poster_url.startswith("//"):
                poster_url = f"https:{poster_url}"
        source_url = f"https://en.wikipedia.org/wiki/{quote(title.replace(' ', '_'))}"
        return poster_url, source_url
    except (requests.RequestException, ValueError) as exc:
        raise ScraperError("Movie poster could not be collected from Wikipedia.") from exc


def ai_movie_lookup(query: str) -> dict[str, object] | None:
    """Use AI knowledge base to find accurate details for movies and TV series only."""
    try:
        import json
        from openai import OpenAI
        from config import Config

        if not Config.OPENROUTER_API_KEY:
            return None

        client = OpenAI(base_url="https://openrouter.ai/api/v1", api_key=Config.OPENROUTER_API_KEY)
        prompt = f"""You are a cinema encyclopedia for movies and TV/web series only.
Analyze the search query: '{query}'.

Step 1: Is this query an actor, actress, director, cast member, or celebrity (e.g. 'Kelly Macdonald', 'Tom Cruise')?
If YES (it is a person/actor/cast member):
Return ONLY this JSON:
{{
  "is_movie_or_series": false,
  "entity_type": "person",
  "name": "Full Person Name",
  "message": "'{query}' is an actor/cast member, not a movie or TV series. Please search for a movie or TV series title."
}}

Step 2: If it IS a real movie or TV/web series:
Return ONLY this JSON:
{{
  "is_movie_or_series": true,
  "entity_type": "movie",
  "title": "Exact Official Movie or Series Title",
  "year": "Release year as 4 digits (e.g. 2014)",
  "genres": ["MainGenre1", "MainGenre2"],
  "language": "Original language",
  "duration": "e.g. 169 minutes (or '5 seasons')",
  "director": "Director or Creator name",
  "cast": ["Actor 1", "Actor 2", "Actor 3", "Actor 4"],
  "description": "80 to 120 word spoiler-free premise synopsis.",
  "rating": 8.5
}}"""
        response = client.chat.completions.create(
            model=Config.OPENROUTER_MODEL or "openrouter/auto",
            messages=[{"role": "user", "content": prompt}],
            response_format={"type": "json_object"},
            max_tokens=600,
            timeout=12,
            extra_headers={"HTTP-Referer": Config.APP_URL, "X-Title": Config.APP_NAME},
        )
        content = (response.choices[0].message.content or "").strip()
        data = json.loads(content)

        if data.get("is_movie_or_series") is False or data.get("entity_type") == "person":
            msg = data.get("message") or f"'{query}' is an actor/cast member, not a movie or TV series. Please search for a movie or TV series title."
            raise NotAMovieOrSeriesError(msg)

        title = _clean(data.get("title") or query)
        year = str(data.get("year") or "Not available")
        genres = data.get("genres") or ["Cinema"]
        language = _clean(data.get("language") or "English")
        duration = _clean(data.get("duration") or "Not available")
        director = _clean(data.get("director") or "Not available")
        cast = data.get("cast") or ["Not available"]
        desc = _clean(data.get("description") or f"A feature film or series released in {year}.")
        rating = data.get("rating")
        try:
            rating = round(float(rating), 1) if rating else None
        except (ValueError, TypeError):
            rating = None

        poster_url = ""
        try:
            poster_url, _ = fetch_movie_poster(title, timeout=6)
        except Exception:
            pass

        return {
            "title": title,
            "year": year,
            "genres": genres if isinstance(genres, list) else [genres],
            "language": language,
            "duration": duration,
            "director": director,
            "cast": cast if isinstance(cast, list) else [cast],
            "description": desc,
            "poster_url": poster_url,
            "rating": rating,
            "source_url": f"https://en.wikipedia.org/wiki/{quote(title.replace(' ', '_'))}",
            "data_source": "ai_knowledge",
        }
    except NotAMovieOrSeriesError:
        raise
    except Exception as exc:
        print(f"[movie_scraper] AI fallback notice for '{query}': {exc}", flush=True)
        return None


def scrape_movie(query: str, timeout: int = 12) -> dict[str, object] | None:
    """Scrape a public Wikipedia movie or TV series article with automatic AI encyclopedia fallback."""
    # 1. Attempt Wikipedia scraping
    try:
        title = _find_page_title(query, timeout)
        if title:
            response = requests.get(
                WIKIPEDIA_API,
                params={"action": "parse", "page": title, "prop": "text", "format": "json"},
                headers=HEADERS,
                timeout=timeout,
            )
            if response.ok:
                html = response.json().get("parse", {}).get("text", {}).get("*")
                if html:
                    soup = BeautifulSoup(html, "html.parser")
                    table = soup.select_one("table.infobox")
                    if table is not None:
                        # Reject actor/person biography articles immediately
                        if _is_person_or_actor(soup, table):
                            raise NotAMovieOrSeriesError(
                                f"'{title}' is an actor/cast member, not a movie or TV series. Please search for a movie or TV series title."
                            )
                        image = table.find("img")
                        poster_url = image.get("src", "") if image else ""
                        if poster_url.startswith("//"):
                            poster_url = f"https:{poster_url}"
                        title_text = _clean(title)
                        display_title = re.sub(r"\s*\((?:\d{4}\s+)?film\)", "", title_text, flags=re.IGNORECASE).strip()
                        released = _table_value(table, ("release date", "released", "release dates", "release", "original release"))
                        genre_value = _table_value(table, ("genre", "genres"))
                        description = _description(soup)
                        genres = [_clean(part) for part in re.split(r"[,/;]", genre_value) if _clean(part)] if genre_value != "Not available" else _infer_genres(description)
                        return {
                            "title": display_title or title_text,
                            "year": _first_year(released),
                            "genres": genres[:4] or ["Cinema"],
                            "language": _language_value(table),
                            "duration": _normalize_duration(_table_value(table, ("running time", "runtime"))),
                            "director": _table_value(table, ("directed by", "director", "created by")),
                            "cast": _table_list(table, ("starring", "cast")),
                            "description": description,
                            "poster_url": poster_url,
                            "rating": None,
                            "source_url": f"https://en.wikipedia.org/wiki/{quote(title_text.replace(' ', '_'))}",
                            "data_source": "wikipedia",
                        }
    except NotAMovieOrSeriesError:
        raise
    except Exception as exc:
        print(f"[movie_scraper] Wikipedia search notice: {exc}. Trying AI knowledge...", flush=True)

    # 2. Seamless AI Movie Encyclopedia fallback so ANY movie can be found
    ai_result = ai_movie_lookup(query)
    if ai_result:
        return ai_result

    return None


def normalize_movie_data(movie: dict) -> dict:
    """Clean both newly scraped movies and older documents already cached in MongoDB."""
    cleaned = dict(movie)
    for field in ("title", "year", "language", "duration", "director", "description"):
        if isinstance(cleaned.get(field), str):
            cleaned[field] = _clean(cleaned[field])
    cleaned["language"] = _normalize_languages(cleaned.get("language", ""))
    cleaned["duration"] = _normalize_duration(cleaned.get("duration", ""))
    if isinstance(cleaned.get("cast"), list):
        cleaned["cast"] = [_clean(value) for value in cleaned["cast"] if _clean(value)][:5]
    genres = [_clean(value) for value in cleaned.get("genres", []) if _clean(value) and _clean(value) != "Not available"]
    cleaned["genres"] = genres[:4] or _infer_genres(cleaned.get("description", "")) or ["Not available"]
    return cleaned


_BACKDROP_CACHE: dict[str, object] = {"expires": 0.0, "items": []}
_BACKDROP_TITLES = [
    ("Interstellar_(film)", "Interstellar", "2014"),
    ("Inception", "Inception", "2010"),
    ("The_Dark_Knight", "The Dark Knight", "2008"),
    ("Arrival_(film)", "Arrival", "2016"),
    ("Parasite_(2019_film)", "Parasite", "2019"),
    ("Dune_(2021_film)", "Dune", "2021"),
    ("Oppenheimer_(film)", "Oppenheimer", "2023"),
    ("La_La_Land", "La La Land", "2016"),
    ("Spirited_Away", "Spirited Away", "2001"),
    ("The_Shawshank_Redemption", "The Shawshank Redemption", "1994"),
    ("Spider-Man:_Into_the_Spider-Verse", "Spider-Man: Into the Spider-Verse", "2018"),
    ("Gladiator_(2000_film)", "Gladiator", "2000"),
]


def fetch_live_movie_posters(timeout: int = 8) -> list[dict[str, str]]:
    """Fetch live photographic movie posters from Wikipedia for the sign-in backdrop."""
    import time

    now = time.time()
    cached_items = _BACKDROP_CACHE.get("items")
    if isinstance(cached_items, list) and cached_items and now < float(_BACKDROP_CACHE.get("expires", 0.0)):
        return list(cached_items)

    meta_by_wiki_title = {wiki.replace("_", " ").casefold(): (display, year) for wiki, display, year in _BACKDROP_TITLES}
    results: list[dict[str, str]] = []
    seen_titles: set[str] = set()

    try:
        resp = requests.get(
            WIKIPEDIA_API,
            params={
                "action": "query",
                "titles": "|".join(wiki for wiki, _, _ in _BACKDROP_TITLES),
                "prop": "pageimages",
                "piprop": "original|thumbnail",
                "pilicense": "any",
                "pithumbsize": 900,
                "format": "json",
            },
            headers=HEADERS,
            timeout=timeout,
        )
        if resp.ok:
            pages = resp.json().get("query", {}).get("pages", {})
            for page in pages.values():
                raw_title = str(page.get("title") or "")
                img_url = (page.get("original") or {}).get("source") or (page.get("thumbnail") or {}).get("source") or ""
                if not img_url or ".svg" in img_url.lower():
                    continue
                img_url = img_url.split("?")[0]
                display, year = meta_by_wiki_title.get(
                    raw_title.casefold(),
                    (re.sub(r"\s*\([^)]*\)$", "", raw_title).strip(), ""),
                )
                key = display.casefold()
                if display and key not in seen_titles:
                    seen_titles.add(key)
                    results.append({"title": display, "year": year, "image_url": img_url})
    except Exception as exc:
        print(f"[movie_scraper] Live backdrop fetch notice: {exc}", flush=True)

    # Supplement with any cached non-SVG posters from MongoDB
    try:
        from database import get_movies_collection
        for doc in get_movies_collection().find({"poster_url": {"$regex": "^https?://"}}).limit(20):
            url = str(doc.get("poster_url") or "")
            if not url or ".svg" in url.lower():
                continue
            title = str(doc.get("title") or "").strip()
            key = title.casefold()
            if title and key not in seen_titles:
                seen_titles.add(key)
                results.append({
                    "title": title,
                    "year": str(doc.get("year") or "").strip(),
                    "image_url": url.split("?")[0],
                })
    except Exception:
        pass

    if results:
        _BACKDROP_CACHE["items"] = results
        _BACKDROP_CACHE["expires"] = now + 900.0
    return results


_IMAGE_BYTES_CACHE: dict[str, tuple[bytes, str, float]] = {}


def get_backdrop_image_by_index(index: int, timeout: int = 8) -> tuple[bytes, str] | None:
    """Fetch and cache live movie poster bytes for a given backdrop index."""
    import time

    items = fetch_live_movie_posters(timeout=timeout)
    if index < 0 or index >= len(items):
        return None
    url = items[index].get("image_url") or ""
    if not url:
        return None

    now = time.time()
    cached = _IMAGE_BYTES_CACHE.get(url)
    if cached and now < cached[2]:
        return cached[0], cached[1]

    try:
        resp = requests.get(url, headers=HEADERS, timeout=timeout)
        if resp.ok and resp.content:
            content_type = resp.headers.get("Content-Type", "image/jpeg").split(";")[0].strip()
            if content_type.startswith("image/"):
                _IMAGE_BYTES_CACHE[url] = (resp.content, content_type, now + 3600.0)
                return resp.content, content_type
    except Exception as exc:
        print(f"[movie_scraper] Image cache notice for {url}: {exc}", flush=True)
    return None
