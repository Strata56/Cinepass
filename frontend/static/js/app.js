(() => {
  const placeholder = "/static/images/movie-placeholder.svg";

  function storageKey(base, userOverride = null) {
    const u = userOverride !== null ? userOverride : (typeof state !== "undefined" ? state.user : null);
    const scope = u && u.id ? `user_${u.id}` : "guest";
    return `cinesuggest_${scope}_${base}`;
  }

  function clearLegacyGlobalStorage() {
    try {
      ["cinesuggest_watchlist", "cinesuggest_liked_movies", "cinesuggest_watch_history"].forEach((k) =>
        localStorage.removeItem(k)
      );
    } catch {
      // ignore storage errors
    }
  }

  function clearGuestStorage() {
    clearLegacyGlobalStorage();
    try {
      ["watchlist", "liked_movies", "watch_history"].forEach((b) =>
        localStorage.removeItem(`cinesuggest_guest_${b}`)
      );
    } catch {
      // ignore storage errors
    }
  }

  // Watchlist storage helper (scoped per user / guest)
  function loadWatchlist(userOverride = null) {
    try {
      const saved = localStorage.getItem(storageKey("watchlist", userOverride));
      return new Set(saved ? JSON.parse(saved) : []);
    } catch {
      return new Set();
    }
  }

  let syncDebounceTimer = null;
  function syncUserData() {
    if (!state.user) return;
    clearTimeout(syncDebounceTimer);
    const targetUserId = state.user.id;
    syncDebounceTimer = setTimeout(async () => {
      if (!state.user || state.user.id !== targetUserId) return;
      try {
        await fetchJson("/api/auth/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            watchlist: [...state.watchlist],
            liked_movies: [...state.likedMovies],
            watch_history: state.watchHistory,
            library_movies: [...state.movies.keys()],
          }),
        });
      } catch (err) {
        console.warn("Could not sync user preferences to cloud:", err);
      }
    }, 500);
  }

  function saveWatchlist(watchlist, skipRemoteSync = false) {
    try {
      localStorage.setItem(storageKey("watchlist"), JSON.stringify([...watchlist]));
    } catch (e) {
      console.warn("Could not save watchlist to localStorage", e);
    }
    if (!skipRemoteSync) syncUserData();
  }

  // Liked movies storage helper (used for AI taste matching)
  function loadLikedMovies(userOverride = null) {
    try {
      const saved = localStorage.getItem(storageKey("liked_movies", userOverride));
      return new Set(saved ? JSON.parse(saved) : []);
    } catch {
      return new Set();
    }
  }

  function saveLikedMovies(liked, skipRemoteSync = false) {
    try {
      localStorage.setItem(storageKey("liked_movies"), JSON.stringify([...liked]));
    } catch (e) {
      console.warn("Could not save liked movies to localStorage", e);
    }
    if (!skipRemoteSync) syncUserData();
  }

  // Watch History storage helper (used for AI genre & watch history recommendations)
  function loadWatchHistory(userOverride = null) {
    try {
      const saved = localStorage.getItem(storageKey("watch_history", userOverride));
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.warn("Could not load watch history", e);
    }
    return [];
  }

  function saveWatchHistory(history, skipRemoteSync = false) {
    try {
      localStorage.setItem(storageKey("watch_history"), JSON.stringify(history));
    } catch (e) {
      console.warn("Could not save watch history", e);
    }
    if (!skipRemoteSync) syncUserData();
  }

  clearLegacyGlobalStorage();

  const state = {
    movies: new Map(),
    watchlist: loadWatchlist(null),
    likedMovies: loadLikedMovies(null),
    watchHistory: loadWatchHistory(null),
    activeFilterTab: "all", // "all" | "watchlist"
    activeMovieId: null,
    spotlightMovieId: null,
    user: null,
  };

  const byId = (id) => document.getElementById(id);
  const escapeHtml = (value) =>
    String(value ?? "Not available").replace(
      /[&<>'"]/g,
      (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", "\"": "&quot;" }[char])
    );
  const text = (value, fallback = "Not available") => String(value ?? "").trim() || fallback;
  const genresFor = (movie) =>
    Array.isArray(movie.genres) && movie.genres.length ? movie.genres : ["Not available"];
  const languagesFor = (movie) =>
    text(movie.language, "")
      .split(/[,;/|]+/)
      .map((val) => val.trim())
      .filter(Boolean);

  const numericRating = (value) => {
    if (value === null || value === undefined || value === "" || value === "Not available") return null;
    const rating = Number(value);
    return Number.isFinite(rating) && rating > 0 ? rating : null;
  };

  const safeUrl = (value) => (/^https?:\/\//i.test(String(value || "")) ? value : "");

  // Toast Notification System
  function showToast(message, type = "info") {
    const container = byId("toast-container");
    if (!container) return;
    const toast = document.createElement("div");
    toast.className = `toast ${type === "success" ? "toast-success" : ""}`;
    toast.innerHTML = `<span>${type === "success" ? "✓" : "ℹ"}</span><span>${escapeHtml(message)}</span>`;
    container.append(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(10px)";
      toast.style.transition = "all 0.25s ease";
      setTimeout(() => toast.remove(), 260);
    }, 3200);
  }

  async function fetchJson(url, options = {}) {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.success) {
      throw new Error(data.message || "Something went wrong. Please try again.");
    }
    return data;
  }

  function setStatus(id, message = "", type = "info") {
    const target = byId(id);
    if (!target) return;
    target.textContent = message;
    target.className = "status-msg";
    if (type === "error") target.classList.add("error");
    if (type === "success") target.classList.add("success");
  }

  function setButtonBusy(button, busy, busyLabel) {
    if (!button) return;
    button.disabled = busy;
    if (busy) {
      button.dataset.originalHtml = button.innerHTML;
      button.innerHTML = `<span>${busyLabel}</span> <span class="spinner" aria-hidden="true">⏳</span>`;
    } else if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
    }
  }

  function updateWatchlistBadges() {
    const count = state.watchlist.size;
    const navCount = byId("nav-watchlist-count");
    const tabCount = byId("tab-watchlist-badge");
    if (navCount) navCount.textContent = count;
    if (tabCount) tabCount.textContent = count;
  }

  function toggleWatchlist(movieId) {
    const movie = state.movies.get(movieId);
    if (!movie) return;

    if (state.watchlist.has(movieId)) {
      state.watchlist.delete(movieId);
      showToast(`Removed "${movie.title}" from watchlist.`);
    } else {
      state.watchlist.add(movieId);
      showToast(`Added "${movie.title}" to your watchlist!`, "success");
    }
    saveWatchlist(state.watchlist);
    updateWatchlistBadges();

    // Re-render cards and modal watchlist buttons
    document.querySelectorAll(`.card-watchlist-btn[data-movie-id="${movieId}"]`).forEach((btn) => {
      btn.classList.toggle("active", state.watchlist.has(movieId));
      btn.setAttribute("aria-label", state.watchlist.has(movieId) ? "Remove from watchlist" : "Add to watchlist");
    });

    const modalWatchlistBtn = document.querySelector(`.btn-modal-watchlist[data-movie-id="${movieId}"]`);
    if (modalWatchlistBtn) {
      const inList = state.watchlist.has(movieId);
      modalWatchlistBtn.classList.toggle("active", inList);
      modalWatchlistBtn.innerHTML = inList
        ? `<span>Saved in Watchlist</span>`
        : `<span>Add to Watchlist</span>`;
    }

    if (state.activeFilterTab === "watchlist") {
      renderMovies();
    }
  }

  // Toggle movie in liked/selected taste list
  function toggleLikedMovie(movieTitle) {
    const title = text(movieTitle);
    if (!title) return;

    if (state.likedMovies.has(title)) {
      state.likedMovies.delete(title);
      showToast(`Removed "${title}" from your favorites.`);
    } else {
      state.likedMovies.add(title);
      showToast(`Added "${title}" to your favorites!`, "success");
    }
    saveLikedMovies(state.likedMovies);
    updateTasteSelectionUI();
    renderMovies();
    renderSpotlight();
  }

  function updateTasteSelectionUI() {
    const count = state.likedMovies.size;
    const badge = byId("selected-movies-badge");
    const clearBtn = byId("clear-selected-movies-btn");
    const btnLabel = byId("recommend-btn-label");

    if (badge) {
      badge.textContent = `${count} selected`;
    }
    if (clearBtn) {
      clearBtn.hidden = count === 0;
    }
    if (btnLabel) {
      btnLabel.textContent = count > 0
        ? `Get Recommendations (${count} selected)`
        : `Get Recommendations`;
    }

    // Update movie card like buttons
    document.querySelectorAll(".card-like-btn").forEach((btn) => {
      const t = btn.dataset.movieTitle;
      const isLiked = state.likedMovies.has(t);
      btn.classList.toggle("active", isLiked);
      btn.title = isLiked ? "Favorited (click to remove)" : "Mark as favorite";
    });

    renderSelectedMoviesTray();
    renderMovieSelectorPills();
  }

  function renderSelectedMoviesTray() {
    const tray = byId("selected-movies-tray");
    if (!tray) return;

    if (state.likedMovies.size === 0) {
      tray.hidden = true;
      tray.replaceChildren();
      return;
    }

    tray.hidden = false;
    tray.replaceChildren();

    state.likedMovies.forEach((title) => {
      const tag = document.createElement("span");
      tag.className = "selected-movie-tag";
      tag.innerHTML = `
        <span>${escapeHtml(title)}</span>
        <button type="button" class="selected-movie-tag-close" data-title="${escapeHtml(title)}" title="Remove ${escapeHtml(title)}">×</button>
      `;
      tag.querySelector(".selected-movie-tag-close").addEventListener("click", () => {
        toggleLikedMovie(title);
      });
      tray.append(tag);
    });
  }

  function addCustomTasteMovie(rawTitle) {
    const title = (rawTitle || "").trim();
    if (!title) return;
    state.likedMovies.add(title);
    saveLikedMovies(state.likedMovies);
    const searchInput = byId("taste-movie-search");
    if (searchInput) searchInput.value = "";
    updateTasteSelectionUI();
    renderMovieSelectorPills();
    renderMovies();
    renderSpotlight();
    showToast(`Added "${title}" to your cinema taste profile!`, "success");
  }

  function renderMovieSelectorPills() {
    const container = byId("movie-selector-pills");
    if (!container) return;

    const filterVal = (byId("taste-movie-search")?.value || "").trim().toLowerCase();
    const allMovies = [...state.movies.values()];

    container.replaceChildren();

    if (allMovies.length === 0) {
      const tip = document.createElement("div");
      tip.style.padding = "10px 4px";
      tip.style.color = "var(--text-muted)";
      tip.style.fontSize = "0.9rem";
      tip.innerHTML = `<span>Type any movie you love above (e.g. <em>Inception, RRR, Avatar, Titanic</em>) and click <strong>+ Add to Taste</strong> to build your taste profile!</span>`;
      container.append(tip);
      return;
    }

    const matching = allMovies.filter((m) => {
      if (!filterVal) return true;
      return (
        m.title.toLowerCase().includes(filterVal) ||
        (m.director && m.director.toLowerCase().includes(filterVal)) ||
        genresFor(m).some((g) => g.toLowerCase().includes(filterVal))
      );
    });

    if (matching.length === 0) {
      const empty = document.createElement("div");
      empty.style.padding = "8px 4px";
      empty.style.display = "flex";
      empty.style.alignItems = "center";
      empty.style.gap = "10px";
      empty.innerHTML = `
        <span style="color: var(--text-muted); font-size: 0.88rem;">"${escapeHtml(filterVal)}" isn't in your library yet.</span>
        <button type="button" class="btn-taste-add" id="btn-add-searched-taste">+ Add "${escapeHtml(filterVal)}" to Taste</button>
      `;
      empty.querySelector("#btn-add-searched-taste")?.addEventListener("click", () => {
        addCustomTasteMovie(filterVal);
      });
      container.append(empty);
      return;
    }

    matching.forEach((movie) => {
      const isSelected = state.likedMovies.has(movie.title);
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = `taste-movie-pill ${isSelected ? "selected" : ""}`;
      pill.innerHTML = `
        <span class="pill-check">${isSelected ? "✓" : "+"}</span>
        <span>${escapeHtml(movie.title)}</span>
        <small style="opacity: 0.65;">(${escapeHtml(text(movie.year))})</small>
      `;
      pill.addEventListener("click", () => {
        toggleLikedMovie(movie.title);
      });
      container.append(pill);
    });
  }

  // ── Watch History & Viewing Profile (Auto-tracked in background) ──
  function trackWatchedMovie(movie) {
    if (!movie || !movie.title) return;
    const clean = movie.title.trim();
    if (state.watchHistory.some((m) => (m.title || "").toLowerCase() === clean.toLowerCase())) {
      return;
    }
    const genres = genresFor(movie).filter((g) => g && g !== "Not available");
    state.watchHistory.unshift({
      title: clean,
      year: movie.year || "",
      genres: genres.length ? genres : ["Cinema"],
      watchedAt: new Date().toISOString(),
    });
    if (state.watchHistory.length > 30) state.watchHistory.pop();
    saveWatchHistory(state.watchHistory);
  }

  function getWatchHistoryGenres() {
    const counts = {};
    for (const movie of state.watchHistory) {
      const genres = Array.isArray(movie.genres) ? movie.genres : [];
      for (const g of genres) {
        if (!g || g === "Not available" || g === "Cinema") continue;
        counts[g] = (counts[g] || 0) + 1;
      }
    }
    return Object.entries(counts)
      .map(([genre, count]) => ({ genre, count }))
      .sort((a, b) => b.count - a.count);
  }

  function recommendSimilarTo(movieTitle) {
    if (!state.likedMovies.has(movieTitle)) {
      state.likedMovies.add(movieTitle);
      saveLikedMovies(state.likedMovies);
      updateTasteSelectionUI();
    }
    showToast(`Finding movies similar to "${movieTitle}"...`, "success");
    const curatorSection = byId("curator-section");
    if (curatorSection) {
      curatorSection.scrollIntoView({ behavior: "smooth" });
    }
    setTimeout(() => {
      byId("recommend-form").dispatchEvent(new Event("submit"));
    }, 400);
  }

  function posterArtwork(movie) {
    const remotePoster = safeUrl(movie.poster_url);
    if (remotePoster) {
      const img = document.createElement("img");
      img.src = remotePoster;
      img.alt = `${movie.title} poster`;
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => {
        img.src = placeholder;
      });
      return img;
    }

    const artwork = document.createElement("div");
    const title = text(movie.title);
    const tone = [...title].reduce((total, character) => total + character.charCodeAt(0), 0) % 6;
    artwork.className = `poster-fallback poster-tone-${tone}`;
    artwork.setAttribute("role", "img");
    artwork.setAttribute("aria-label", `${title} poster artwork`);
    artwork.innerHTML = `
      <span class="poster-monogram">${escapeHtml(title.charAt(0))}</span>
      <strong>${escapeHtml(title)}</strong>
      <small>${escapeHtml(genresFor(movie)[0])} • ${escapeHtml(text(movie.year))}</small>
    `;
    return artwork;
  }

  function movieCard(movie) {
    const card = document.createElement("article");
    card.className = "movie-card";
    card.dataset.id = movie.id;

    const posterWrap = document.createElement("div");
    posterWrap.className = "card-poster-wrap";
    posterWrap.append(posterArtwork(movie));

    // Rating badge
    const rating = numericRating(movie.rating);
    if (rating) {
      const ratingBadge = document.createElement("div");
      ratingBadge.className = "card-badge-rating";
      ratingBadge.innerHTML = `★ ${rating.toFixed(1)}`;
      posterWrap.append(ratingBadge);
    }

    // Like button (Thumbs-up SVG icon for favorites/taste)
    const isLiked = state.likedMovies.has(movie.title);
    const likeBtn = document.createElement("button");
    likeBtn.type = "button";
    likeBtn.className = `card-like-btn ${isLiked ? "active" : ""}`;
    likeBtn.dataset.movieTitle = movie.title;
    likeBtn.title = isLiked ? "Favorited (click to remove)" : "Mark as favorite";
    likeBtn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>
      </svg>
    `;
    likeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleLikedMovie(movie.title);
    });
    posterWrap.append(likeBtn);

    // Watchlist Heart Button
    const isSaved = state.watchlist.has(movie.id);
    const watchlistBtn = document.createElement("button");
    watchlistBtn.type = "button";
    watchlistBtn.className = `card-watchlist-btn ${isSaved ? "active" : ""}`;
    watchlistBtn.dataset.movieId = movie.id;
    watchlistBtn.setAttribute("aria-label", isSaved ? "Remove from watchlist" : "Add to watchlist");
    watchlistBtn.title = isSaved ? "Remove from watchlist" : "Save to watchlist";
    watchlistBtn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
      </svg>
    `;
    watchlistBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleWatchlist(movie.id);
    });
    posterWrap.append(watchlistBtn);
    posterWrap.addEventListener("click", () => openModal(movie.id));

    const body = document.createElement("div");
    body.className = "card-body";
    body.innerHTML = `
      <h3 class="card-title" title="${escapeHtml(movie.title)}">${escapeHtml(movie.title)}</h3>
      <div class="card-meta">
        <span>${escapeHtml(text(movie.year))}</span>
        <span>${escapeHtml(genresFor(movie)[0])}</span>
        <span>${escapeHtml(text(movie.language))}</span>
      </div>
      <div class="card-actions">
        <button class="btn-card-details" type="button">Details</button>
        <button class="btn-card-summary" type="button">Overview</button>
        <button class="btn-card-similar" type="button" title="Find titles similar to ${escapeHtml(movie.title)}">Similar</button>
      </div>
    `;

    body.querySelector(".card-title").addEventListener("click", () => openModal(movie.id));
    body.querySelector(".btn-card-details").addEventListener("click", () => openModal(movie.id));
    body.querySelector(".btn-card-summary").addEventListener("click", (e) => {
      requestSummary(movie.id, false, e.currentTarget);
    });
    body.querySelector(".btn-card-similar").addEventListener("click", () => {
      recommendSimilarTo(movie.title);
    });

    card.append(posterWrap, body);
    return card;
  }

  function getUserTasteProfile() {
    const likedTitles = new Set([...state.likedMovies].map((t) => t.trim().toLowerCase()).filter(Boolean));
    const likedGenres = new Set();
    const likedDirectors = new Set();

    state.movies.forEach((m) => {
      const t = (m.title || "").trim().toLowerCase();
      if (likedTitles.has(t)) {
        genresFor(m).forEach((g) => {
          const gLow = g.trim().toLowerCase();
          if (gLow && gLow !== "cinema" && gLow !== "not available") likedGenres.add(gLow);
        });
        if (m.director && m.director !== "Not available") {
          likedDirectors.add(m.director.trim().toLowerCase());
        }
      }
    });

    state.watchHistory.forEach((h) => {
      (Array.isArray(h.genres) ? h.genres : []).forEach((g) => {
        const gLow = String(g || "").trim().toLowerCase();
        if (gLow && gLow !== "cinema" && gLow !== "not available") likedGenres.add(gLow);
      });
    });

    return {
      likedTitles,
      likedGenres,
      likedDirectors,
      hasPreferences: likedTitles.size > 0 || state.watchlist.size > 0 || likedGenres.size > 0,
    };
  }

  function movieLikingScore(movie, profile) {
    let score = 0;
    const titleLow = (movie.title || "").trim().toLowerCase();
    if (titleLow && profile.likedTitles.has(titleLow)) score += 60;
    if (state.watchlist.has(movie.id)) score += 20;
    genresFor(movie).forEach((g) => {
      const gLow = g.trim().toLowerCase();
      if (gLow && gLow !== "cinema" && gLow !== "not available" && profile.likedGenres.has(gLow)) {
        score += 25;
      }
    });
    const dLow = (movie.director || "").trim().toLowerCase();
    if (dLow && dLow !== "not available" && profile.likedDirectors.has(dLow)) score += 15;
    score += (numericRating(movie.rating) ?? 0) * 0.5;
    return score;
  }

  function renderSpotlight() {
    const spotlightSec = byId("spotlight-section");
    const container = byId("spotlight-card");
    if (!spotlightSec || !container) return;

    const profile = getUserTasteProfile();
    const sorted = [...state.movies.values()].sort((a, b) => {
      if (profile.hasPreferences) {
        const diff = movieLikingScore(b, profile) - movieLikingScore(a, profile);
        if (diff !== 0) return diff;
      }
      return (numericRating(b.rating) ?? 0) - (numericRating(a.rating) ?? 0);
    });
    const featured = sorted[0];
    if (!featured) {
      spotlightSec.hidden = true;
      container.replaceChildren();
      state.spotlightMovieId = null;
      return;
    }

    state.spotlightMovieId = featured.id;
    spotlightSec.hidden = false;
    container.innerHTML = "";

    const posterWrap = document.createElement("div");
    posterWrap.className = "spotlight-poster";
    posterWrap.append(posterArtwork(featured));

    const body = document.createElement("div");
    body.className = "spotlight-body";
    const rating = numericRating(featured.rating);
    const trailerUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(featured.title + " " + (featured.year || "") + " trailer")}`;
    const spotlightTagText = profile.hasPreferences
      ? `Picked for ${state.user ? escapeHtml(state.user.name.split(" ")[0]) : "you"}`
      : "Featured title";

    body.innerHTML = `
      <div class="spotlight-tag">${spotlightTagText}</div>
      <h2 class="spotlight-title">${escapeHtml(featured.title)}</h2>
      <div class="spotlight-meta">
        ${rating ? `<span class="rating-badge">★ ${rating.toFixed(1)} IMDb</span>` : ""}
        <span>${escapeHtml(text(featured.year))}</span>
        <span>${escapeHtml(genresFor(featured).join(", "))}</span>
        <span>${escapeHtml(text(featured.duration))}</span>
        <span>${escapeHtml(text(featured.language))}</span>
      </div>
      <p class="spotlight-desc">${escapeHtml(text(featured.description))}</p>
      <div class="spotlight-actions">
        <button type="button" class="btn-primary" id="spotlight-details-btn">
          <span>View Details</span>
          <span aria-hidden="true">→</span>
        </button>
        <a href="${escapeHtml(trailerUrl)}" target="_blank" rel="noopener noreferrer" class="btn-ghost" title="Watch official trailer on YouTube">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
            <path d="M19.615 3.184c-3.604-.246-11.631-.245-15.23 0-3.897.266-4.356 2.62-4.385 8.816.029 6.185.484 8.549 4.385 8.816 3.6.245 11.626.246 15.23 0 3.897-.266 4.356-2.62 4.385-8.816-.029-6.185-.484-8.549-4.385-8.816zm-10.615 12.816v-8l8 3.993-8 4.007z"/>
          </svg>
          <span>Trailer ↗</span>
        </a>
        <button type="button" class="btn-ghost" id="spotlight-similar-btn">
          <span>Find Similar</span>
        </button>
      </div>
    `;

    body.querySelector("#spotlight-details-btn").addEventListener("click", () => openModal(featured.id));
    body.querySelector("#spotlight-similar-btn").addEventListener("click", () => {
      recommendSimilarTo(featured.title);
    });

    container.append(posterWrap, body);
  }

  function populateFilters() {
    const movies = [...state.movies.values()];
    const genreSelect = byId("genre-filter");
    const langSelect = byId("language-filter");

    const currentGenre = genreSelect.value;
    const currentLang = langSelect.value;

    const allGenres = new Set(movies.flatMap(genresFor).filter((val) => val && val !== "Not available"));
    const allLangs = new Set(movies.flatMap(languagesFor));

    genreSelect.innerHTML = '<option value="">All Genres</option>';
    [...allGenres].sort().forEach((genre) => {
      const opt = document.createElement("option");
      opt.value = genre;
      opt.textContent = genre;
      genreSelect.append(opt);
    });
    if ([...genreSelect.options].some((o) => o.value === currentGenre)) {
      genreSelect.value = currentGenre;
    }

    langSelect.innerHTML = '<option value="">All Languages</option>';
    [...allLangs].sort().forEach((lang) => {
      const opt = document.createElement("option");
      opt.value = lang;
      opt.textContent = lang;
      langSelect.append(opt);
    });
    if ([...langSelect.options].some((o) => o.value === currentLang)) {
      langSelect.value = currentLang;
    }
  }

  function renderMovies() {
    const grid = byId("movie-grid");
    if (!grid) return;

    const genre = byId("genre-filter").value.toLowerCase();
    const language = byId("language-filter").value.toLowerCase();
    const minRating = Number(byId("rating-filter").value) || 0;
    const filterQuery = (byId("library-filter-input")?.value || "").trim().toLowerCase();
    const sortBy = byId("sort-filter")?.value || "for_you";

    let list = [...state.movies.values()];

    if (state.activeFilterTab === "watchlist") {
      list = list.filter((m) => state.watchlist.has(m.id));
    }

    list = list.filter((movie) => {
      const matchGenre = !genre || genresFor(movie).some((g) => g.toLowerCase() === genre);
      const matchLang = !language || languagesFor(movie).some((l) => l.toLowerCase() === language);
      const matchRating = (numericRating(movie.rating) ?? 0) >= minRating;

      let matchText = true;
      if (filterQuery) {
        matchText = (movie.title || "").toLowerCase().includes(filterQuery);
      }

      return matchGenre && matchLang && matchRating && matchText;
    });

    if (sortBy === "for_you") {
      const profile = getUserTasteProfile();
      if (profile.hasPreferences) {
        list.sort((a, b) => movieLikingScore(b, profile) - movieLikingScore(a, profile));
      }
    } else if (sortBy === "rating_desc") {
      list.sort((a, b) => (numericRating(b.rating) ?? 0) - (numericRating(a.rating) ?? 0));
    } else if (sortBy === "year_desc") {
      list.sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0));
    } else if (sortBy === "title_asc") {
      list.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
    }

    grid.replaceChildren();

    if (!list.length) {
      const isWatchlist = state.activeFilterTab === "watchlist";
      if (isWatchlist) {
        grid.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
              </svg>
            </div>
            <p>Your watchlist is empty. Click the heart on any title to save it here for later.</p>
          </div>
        `;
      } else if (state.movies.size === 0) {
        grid.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"></rect>
                <line x1="7" y1="2" x2="7" y2="22"></line>
                <line x1="17" y1="2" x2="17" y2="22"></line>
                <line x1="2" y1="12" x2="22" y2="12"></line>
              </svg>
            </div>
            <p style="font-size: 1.12rem; font-weight: 700; color: #f3f4f6; margin-bottom: 6px;">Start building your library</p>
            <p style="color: var(--text-secondary); max-width: 460px; margin: 0 auto 18px; line-height: 1.55;">
              Search for any movie or series above to see cast details, watch trailers, and save it to your collection.
            </p>
            <div class="trending-pills" style="justify-content: center;">
              <span class="trending-label">Try searching:</span>
              <button type="button" class="quick-pill" data-search="Interstellar">Interstellar</button>
              <button type="button" class="quick-pill" data-search="Breaking Bad">Breaking Bad</button>
              <button type="button" class="quick-pill" data-search="Inception">Inception</button>
              <button type="button" class="quick-pill" data-search="Titanic">Titanic</button>
              <button type="button" class="quick-pill" data-search="Avatar">Avatar</button>
            </div>
          </div>
        `;
        grid.querySelectorAll(".quick-pill").forEach((pill) => {
          pill.addEventListener("click", () => {
            const searchInput = byId("movie-search");
            if (searchInput) {
              searchInput.value = pill.dataset.search;
              byId("search-clear-btn").hidden = false;
              byId("search-form").dispatchEvent(new Event("submit"));
            }
          });
        });
      } else {
        grid.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="11" cy="11" r="8"></circle>
                <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
              </svg>
            </div>
            <p>No titles matched your current filters. Try resetting filters or searching above.</p>
          </div>
        `;
      }
    } else {
      list.forEach((movie) => grid.append(movieCard(movie)));
    }

    const totalCount = state.activeFilterTab === "watchlist" ? state.watchlist.size : state.movies.size;
    byId("movie-count").textContent = `Showing ${list.length} of ${totalCount} title${totalCount === 1 ? "" : "s"}`;

    const hasActiveFilters = genre || language || minRating > 0 || filterQuery;
    const filterIndicator = byId("active-filter-indicator");
    if (filterIndicator) {
      filterIndicator.hidden = !hasActiveFilters;
    }
  }

  function addMovie(movie) {
    if (!movie || !movie.id) return;
    state.movies.set(movie.id, movie);
    populateFilters();
    renderMovies();
    renderSpotlight();
    renderMovieSelectorPills();
    syncUserData();
  }

  async function loadMovies() {
    setStatus("movies-status", "Loading your library...");
    try {
      const data = await fetchJson("/api/movies?limit=100");
      state.movies.clear();
      data.movies.forEach((movie) => state.movies.set(movie.id, movie));
      populateFilters();
      renderMovies();
      renderSpotlight();
      renderMovieSelectorPills();
      updateTasteSelectionUI();
      setStatus("movies-status", "");
    } catch (error) {
      console.warn("loadMovies error:", error);
      setStatus("movies-status", error.message, "error");
    }
  }

  async function checkStats() {
    try {
      await fetchJson("/api/stats");
    } catch {
      // ignore
    }
  }

  function summaryMarkup(movie) {
    if (!movie.ai_summary) {
      return `
        <div class="ai-summary-card">
          <div class="ai-summary-header">
            <span class="ai-summary-title">Spoiler-Free Overview</span>
          </div>
          <p class="ai-summary-text" style="color: var(--text-muted);">
            Get a quick breakdown of the premise, tone, and who will enjoy this title — without spoilers.
          </p>
          <button class="btn-primary btn-regenerate" type="button" data-trigger-summary="${escapeHtml(movie.id)}">
            <span>Read Overview</span>
          </button>
        </div>
      `;
    }

    return `
      <div class="ai-summary-card">
        <div class="ai-summary-header">
          <span class="ai-summary-title">Spoiler-Free Overview</span>
        </div>
        <p class="ai-summary-text">${escapeHtml(movie.ai_summary)}</p>
        <div class="ai-summary-tags">
          <div><b>Genre:</b> ${escapeHtml(text(movie.summary_genre))}</div>
          <div><b>Mood:</b> ${escapeHtml(text(movie.summary_mood))}</div>
          <div style="grid-column: 1 / -1;"><b>Great for:</b> ${escapeHtml(text(movie.summary_suitable_for))}</div>
        </div>
        <button class="btn-regenerate" type="button" data-regenerate="${escapeHtml(movie.id)}">
          <span>Refresh Overview</span>
        </button>
      </div>
    `;
  }

  function openModal(movieId) {
    const movie = state.movies.get(movieId);
    if (!movie) return;
    state.activeMovieId = movieId;
    trackWatchedMovie(movie);

    const rating = numericRating(movie.rating);
    const source = safeUrl(movie.source_url);
    const isSaved = state.watchlist.has(movieId);
    const trailerUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(movie.title + " " + (movie.year || "") + " trailer")}`;

    const modalContent = byId("modal-content");
    modalContent.innerHTML = `
      <div class="modal-inner">
        <div class="modal-poster-wrap"></div>
        <div class="modal-content-body">
          <div class="modal-badge-row">
            ${rating ? `<span class="rating-badge">★ ${rating.toFixed(1)} IMDb</span>` : ""}
          </div>
          <h2 id="modal-title" class="modal-title">${escapeHtml(movie.title)}</h2>
          <div class="modal-genres">
            ${genresFor(movie).map((g) => `<span class="genre-chip">${escapeHtml(g)}</span>`).join("")}
          </div>

          <div class="modal-meta-grid">
            <div class="meta-item"><b>Released</b><span>${escapeHtml(text(movie.year))}</span></div>
            <div class="meta-item"><b>Runtime</b><span>${escapeHtml(text(movie.duration))}</span></div>
            <div class="meta-item"><b>Language</b><span>${escapeHtml(text(movie.language))}</span></div>
            <div class="meta-item"><b>Director</b><span>${escapeHtml(text(movie.director))}</span></div>
            <div class="meta-item" style="grid-column: 1 / -1;">
              <b>Cast</b>
              <span>${escapeHtml((Array.isArray(movie.cast) ? movie.cast : ["Not available"]).join(", "))}</span>
            </div>
          </div>

          <p class="modal-synopsis">${escapeHtml(text(movie.description))}</p>

          <div class="modal-action-bar">
            <a href="${escapeHtml(trailerUrl)}" target="_blank" rel="noopener noreferrer" class="btn-trailer" title="Watch trailer on YouTube">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                <path d="M19.615 3.184c-3.604-.246-11.631-.245-15.23 0-3.897.266-4.356 2.62-4.385 8.816.029 6.185.484 8.549 4.385 8.816 3.6.245 11.626.246 15.23 0 3.897-.266 4.356-2.62 4.385-8.816-.029-6.185-.484-8.549-4.385-8.816zm-10.615 12.816v-8l8 3.993-8 4.007z"/>
              </svg>
              <span>Watch Trailer ↗</span>
            </a>

            <button type="button" class="btn-modal-watchlist ${isSaved ? "active" : ""}" data-movie-id="${escapeHtml(movieId)}">
              <span>${isSaved ? "Saved in Watchlist" : "Add to Watchlist"}</span>
            </button>

            <button type="button" class="btn-ghost" id="modal-similar-btn" title="Find titles similar to ${escapeHtml(movie.title)}">
              <span>Find Similar</span>
            </button>

            ${source ? `<a class="source-anchor" href="${escapeHtml(source)}" target="_blank" rel="noopener noreferrer">Read more ↗</a>` : ""}
          </div>

          ${summaryMarkup(movie)}
        </div>
      </div>
    `;

    modalContent.querySelector(".modal-poster-wrap").append(posterArtwork(movie));

    modalContent.querySelector(".btn-modal-watchlist").addEventListener("click", () => {
      toggleWatchlist(movieId);
    });

    modalContent.querySelector("#modal-similar-btn").addEventListener("click", () => {
      closeModal();
      recommendSimilarTo(movie.title);
    });

    const triggerSummary = modalContent.querySelector("[data-trigger-summary]");
    if (triggerSummary) {
      triggerSummary.addEventListener("click", (e) => requestSummary(movieId, false, e.currentTarget));
    }
    const regenerate = modalContent.querySelector("[data-regenerate]");
    if (regenerate) {
      regenerate.addEventListener("click", (e) => requestSummary(movieId, true, e.currentTarget));
    }

    byId("movie-modal").hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeModal() {
    byId("movie-modal").hidden = true;
    document.body.style.overflow = "";
    state.activeMovieId = null;
  }

  async function requestSummary(movieId, regenerate, button) {
    if (button) {
      setButtonBusy(button, true, "Loading overview...");
    }
    if (state.activeMovieId !== movieId || byId("movie-modal").hidden) {
      openModal(movieId);
    }

    const summaryCard = byId("modal-content").querySelector(".ai-summary-card");
    if (summaryCard) {
      summaryCard.innerHTML = `
        <div class="ai-summary-header">
          <span class="ai-summary-title">Preparing Spoiler-Free Overview...</span>
        </div>
        <p class="ai-summary-text" style="color: var(--text-secondary);">
          Putting together themes, mood, and audience notes for this title...
        </p>
      `;
    }

    try {
      const data = await fetchJson("/api/summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ movie_id: movieId, regenerate }),
      });

      const movie = state.movies.get(movieId);
      if (movie) {
        Object.assign(movie, {
          ai_summary: data.result.summary,
          summary_genre: data.result.genre,
          summary_mood: data.result.mood,
          summary_suitable_for: data.result.suitable_for,
          summary_provider: data.provider,
        });
      }

      showToast(`Overview ready for "${data.result.title}".`, "success");
      if (state.activeMovieId === movieId) {
        openModal(movieId);
      }
    } catch (error) {
      if (state.activeMovieId === movieId) {
        const target = byId("modal-content").querySelector(".ai-summary-card");
        if (target) {
          target.innerHTML = `
            <div class="ai-summary-header">
              <span class="ai-summary-title" style="color: #f87171;">Overview Unavailable</span>
            </div>
            <p class="ai-summary-text" style="color: #f87171;">${escapeHtml(error.message)}</p>
            <button class="btn-regenerate" type="button" data-regenerate="${escapeHtml(movieId)}">
              <span>Try Again</span>
            </button>
          `;
          target.querySelector("[data-regenerate]").addEventListener("click", (e) => {
            requestSummary(movieId, true, e.currentTarget);
          });
        }
      }
      showToast(error.message, "error");
    } finally {
      if (button) setButtonBusy(button, false);
    }
  }

  // Search Form Submit
  byId("search-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = byId("movie-search");
    const button = byId("search-submit-btn");
    const query = input.value.trim();

    if (!query) {
      return setStatus("search-status", "Enter a movie or series title to search.", "error");
    }

    setButtonBusy(button, true, "Searching...");
    setStatus("search-status", `Looking up "${query}"...`);

    try {
      const data = await fetchJson("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query }),
      });

      addMovie(data.movie);
      setStatus(
        "search-status",
        `Added "${data.movie.title}" (${data.movie.year || "Unknown"}) to your library.`,
        "success"
      );
      showToast(`Found "${data.movie.title}"!`, "success");
      input.value = "";
      byId("search-clear-btn").hidden = true;

      byId("library-section").scrollIntoView({ behavior: "smooth" });
      setTimeout(() => openModal(data.movie.id), 600);
    } catch (error) {
      setStatus("search-status", error.message, "error");
      showToast(error.message, "error");
    } finally {
      setButtonBusy(button, false);
    }
  });

  // Search input clear button
  const searchInput = byId("movie-search");
  const searchClearBtn = byId("search-clear-btn");
  searchInput.addEventListener("input", () => {
    searchClearBtn.hidden = !searchInput.value.trim();
  });
  searchClearBtn.addEventListener("click", () => {
    searchInput.value = "";
    searchClearBtn.hidden = true;
    searchInput.focus();
  });

  // Quick Trending Pills
  document.querySelectorAll(".quick-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const movieQuery = pill.dataset.search;
      searchInput.value = movieQuery;
      searchClearBtn.hidden = false;
      byId("search-form").dispatchEvent(new Event("submit"));
    });
  });

  // Taste search and add in movie selector
  const tasteSearch = byId("taste-movie-search");
  const tasteAddBtn = byId("taste-add-movie-btn");
  if (tasteSearch) {
    tasteSearch.addEventListener("input", () => {
      renderMovieSelectorPills();
    });
    tasteSearch.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addCustomTasteMovie(tasteSearch.value);
      }
    });
  }
  if (tasteAddBtn) {
    tasteAddBtn.addEventListener("click", () => {
      if (tasteSearch) addCustomTasteMovie(tasteSearch.value);
    });
  }

  // Clear selected movies button
  const clearSelectedBtn = byId("clear-selected-movies-btn");
  if (clearSelectedBtn) {
    clearSelectedBtn.addEventListener("click", () => {
      state.likedMovies.clear();
      saveLikedMovies(state.likedMovies);
      updateTasteSelectionUI();
      renderMovies();
      renderSpotlight();
      showToast("Cleared selected taste movies.");
    });
  }

  // ── Personalized Recommendation Logic ──
  async function executeRecommendation(payload, loadingMsg = "Finding great picks for you...", triggerButton = null, options = {}) {
    const { scrollToSection = true, showSuccessToast = true } = options;
    if (triggerButton) setButtonBusy(triggerButton, true, "Finding picks...");
    setStatus("recommend-status", loadingMsg);

    const tasteSummaryBox = byId("taste-summary-container");
    if (tasteSummaryBox) {
      tasteSummaryBox.hidden = true;
      tasteSummaryBox.replaceChildren();
    }
    byId("recommendation-results").replaceChildren();

    try {
      const data = await fetchJson("/api/recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (data.taste_summary && tasteSummaryBox) {
        tasteSummaryBox.hidden = false;
        tasteSummaryBox.innerHTML = `
          <div class="taste-profile-card">
            <span class="taste-profile-badge">Your Taste Notes</span>
            <p class="taste-profile-text">${escapeHtml(data.taste_summary)}</p>
          </div>
        `;
      }

      data.recommendations.forEach((item) => {
        const card = document.createElement("article");
        card.className = "rec-card";
        const trailerUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(item.title + " " + (item.year || "") + " trailer")}`;

        card.innerHTML = `
          <div class="rec-score-badge">★ ${escapeHtml(item.match_score || "98% Match")}</div>
          <h3 class="rec-title">${escapeHtml(item.title)}</h3>
          <div class="rec-meta">${escapeHtml(item.year)} · ${escapeHtml(item.genre)} · ${escapeHtml(item.language)}</div>
          <p class="rec-reason">${escapeHtml(item.reason)}</p>
          <div class="rec-actions">
            <a href="${escapeHtml(trailerUrl)}" target="_blank" rel="noopener noreferrer" class="btn-trailer" style="padding: 7px 12px; font-size: 0.8rem;">
              <span>Watch Trailer ↗</span>
            </a>
            <button type="button" class="btn-rec-search">Add to Library</button>
          </div>
        `;

        card.querySelector(".btn-rec-search").addEventListener("click", () => {
          const searchInput = byId("movie-search");
          const searchClearBtn = byId("search-clear-btn");
          if (searchInput) searchInput.value = item.title;
          if (searchClearBtn) searchClearBtn.hidden = false;
          window.scrollTo({ top: 0, behavior: "smooth" });
          setTimeout(() => {
            byId("search-form")?.dispatchEvent(new Event("submit"));
          }, 300);
        });

        byId("recommendation-results").append(card);
      });

      setStatus("recommend-status", "Here are 3 picks picked around your taste.", "success");
      if (showSuccessToast) showToast("Your recommendations are ready!", "success");
      if (scrollToSection) byId("curator-section")?.scrollIntoView({ behavior: "smooth" });
    } catch (error) {
      setStatus("recommend-status", error.message, "error");
      if (showSuccessToast) showToast(error.message, "error");
    } finally {
      if (triggerButton) setButtonBusy(triggerButton, false);
    }
  }

  // Recommendation Form Submit
  byId("recommend-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = byId("recommend-button");
    const moodVal = byId("mood").value;
    const genreVal = byId("preferred-genre").value;
    const langVal = byId("preferred-language").value;
    const reqVal = byId("recommendation-request").value;

    const selectedList = [...state.likedMovies];
    const watchedTitles = state.watchHistory.map((m) => m.title);
    const topGenres = getWatchHistoryGenres().map((g) => g.genre);

    if (!selectedList.length && !watchedTitles.length && !moodVal && !genreVal && !langVal && !reqVal) {
      return setStatus(
        "recommend-status",
        "Pick at least one title you like, choose a mood, or tell us what you're looking for.",
        "error"
      );
    }

    const payload = {
      selected_movies: selectedList,
      watch_history: watchedTitles,
      watch_history_genres: topGenres,
      mood: moodVal,
      genre: genreVal,
      language: langVal,
      request: reqVal,
    };

    executeRecommendation(
      payload,
      selectedList.length
        ? `Finding picks similar to ${selectedList.slice(0, 3).join(", ")}...`
        : "Finding great picks for you...",
      button
    );
  });

  // Preset chips in AI Curator
  document.querySelectorAll(".preset-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      byId("mood").value = chip.dataset.mood || "";
      byId("preferred-genre").value = chip.dataset.genre || "";
      byId("preferred-language").value = chip.dataset.lang || "";
      byId("recommendation-request").value = chip.dataset.req || "";
      byId("recommend-form").dispatchEvent(new Event("submit"));
    });
  });

  // Tab switching (All Movies vs Watchlist)
  const tabAll = byId("tab-all");
  const tabWatchlist = byId("tab-watchlist");

  tabAll.addEventListener("click", () => {
    state.activeFilterTab = "all";
    tabAll.classList.add("active");
    tabWatchlist.classList.remove("active");
    renderMovies();
  });

  tabWatchlist.addEventListener("click", () => {
    state.activeFilterTab = "watchlist";
    tabWatchlist.classList.add("active");
    tabAll.classList.remove("active");
    renderMovies();
  });

  byId("nav-watchlist-btn").addEventListener("click", () => {
    tabWatchlist.click();
    byId("library-section").scrollIntoView({ behavior: "smooth" });
  });

  // Filter listeners
  ["genre-filter", "language-filter", "rating-filter", "sort-filter"].forEach((id) => {
    const el = byId(id);
    if (el) el.addEventListener("change", renderMovies);
  });

  const libraryFilterInput = byId("library-filter-input");
  if (libraryFilterInput) {
    libraryFilterInput.addEventListener("input", renderMovies);
  }

  // Reset filters button
  byId("reset-filters-btn").addEventListener("click", () => {
    byId("genre-filter").value = "";
    byId("language-filter").value = "";
    byId("rating-filter").value = "0";
    byId("sort-filter").value = "for_you";
    if (libraryFilterInput) libraryFilterInput.value = "";
    renderMovies();
    showToast("Filters reset.");
  });

  // Modal event listeners
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", closeModal);
  });

  // ==========================================================================
  // Start Sign In Page, Live Movie Photo Backdrop & User Handling
  // ==========================================================================
  const authLanding = byId("auth-landing");
  const appShell = byId("app-shell");
  const authBackdropWall = byId("auth-backdrop-wall");
  const authOpenBtn = byId("auth-open-btn");
  const userProfileMenu = byId("user-profile-menu");
  const userProfileBtn = byId("user-profile-btn");
  const userDropdown = byId("user-dropdown");
  const tabLogin = byId("tab-login");
  const tabRegister = byId("tab-register");
  const loginForm = byId("login-form");
  const registerForm = byId("register-form");
  const switchToRegister = byId("switch-to-register");
  const switchToLogin = byId("switch-to-login");
  const authLogoutBtn = byId("auth-logout-btn");
  const dropdownWatchlistBtn = byId("dropdown-watchlist-btn");
  const dropdownTasteBtn = byId("dropdown-taste-btn");

  let backdropMovies = [];

  function renderBackdropTiles() {
    if (!authBackdropWall || !backdropMovies.length) return;
    authBackdropWall.replaceChildren();

    const stage = document.createElement("div");
    stage.className = "auth-backdrop-stage";

    const rowCount = 9;
    const durations = [44, 52, 40, 56, 46, 50, 42, 54, 48];
    const minRowMovies = 14;

    for (let r = 0; r < rowCount; r++) {
      const row = document.createElement("div");
      row.className = "auth-backdrop-row";

      const track = document.createElement("div");
      track.className = "auth-backdrop-track";
      track.style.setProperty("--flow-duration", `${durations[r % durations.length]}s`);
      track.style.setProperty("--flow-delay", `${-(r * 5)}s`);

      const rowSequence = [];
      while (rowSequence.length < minRowMovies) {
        for (let i = 0; i < backdropMovies.length && rowSequence.length < minRowMovies; i++) {
          const idx = (i + r * 3) % backdropMovies.length;
          rowSequence.push(backdropMovies[idx]);
        }
      }

      // Duplicate sequence twice for seamless infinite diagonal scroll (top-right -> bottom-left)
      const fullTrackMovies = [...rowSequence, ...rowSequence];
      fullTrackMovies.forEach((movie) => {
        const tile = document.createElement("div");
        tile.className = "auth-backdrop-tile";
        const img = document.createElement("img");
        img.src = movie.image_url;
        img.alt = "";
        img.decoding = "async";
        img.loading = "eager";
        img.addEventListener("load", () => img.classList.add("is-visible"));
        img.addEventListener("error", () => tile.remove());
        if (img.complete) img.classList.add("is-visible");
        tile.append(img);
        track.append(tile);
      });

      row.append(track);
      stage.append(row);
    }

    authBackdropWall.append(stage);
  }

  async function initBackdropWall() {
    if (backdropMovies.length) {
      if (!authBackdropWall?.children.length) renderBackdropTiles();
      return;
    }
    try {
      const data = await fetchJson("/api/backdrop-movies");
      if (Array.isArray(data.movies) && data.movies.length) {
        backdropMovies = data.movies;
        renderBackdropTiles();
      }
    } catch (err) {
      console.warn("Could not load backdrop movie photos:", err);
    }
  }

  function showAuthLanding(defaultTab = "login") {
    setStatus("login-status", "");
    setStatus("register-status", "");
    switchAuthTab(defaultTab);
    if (appShell) appShell.hidden = true;
    if (authLanding) authLanding.hidden = false;
    window.scrollTo({ top: 0 });
    initBackdropWall();
  }

  function showAppShell() {
    if (authLanding) authLanding.hidden = true;
    if (appShell) appShell.hidden = false;
  }

  function updateUserAuthUI() {
    if (state.user) {
      if (authOpenBtn) authOpenBtn.hidden = true;
      if (userProfileMenu) userProfileMenu.hidden = false;
      const firstName = (state.user.name || "User").trim().split(" ")[0];
      const initials = (state.user.name || "U").trim()[0].toUpperCase();
      if (byId("user-display-name")) byId("user-display-name").textContent = firstName;
      if (byId("user-avatar-initials")) byId("user-avatar-initials").textContent = initials;
      if (byId("dropdown-full-name")) byId("dropdown-full-name").textContent = state.user.name;
      if (byId("dropdown-email")) byId("dropdown-email").textContent = state.user.email;
      if (byId("dropdown-watchlist-count")) byId("dropdown-watchlist-count").textContent = state.watchlist.size;
    } else {
      if (authOpenBtn) authOpenBtn.hidden = false;
      if (userProfileMenu) userProfileMenu.hidden = true;
      if (userDropdown) userDropdown.hidden = true;
      if (userProfileBtn) userProfileBtn.setAttribute("aria-expanded", "false");
    }
  }

  function switchAuthTab(tab) {
    if (tab === "login") {
      tabLogin?.classList.add("active");
      tabRegister?.classList.remove("active");
      tabLogin?.setAttribute("aria-selected", "true");
      tabRegister?.setAttribute("aria-selected", "false");
      if (loginForm) loginForm.hidden = false;
      if (registerForm) registerForm.hidden = true;
      if (authLanding && !authLanding.hidden) byId("login-email")?.focus();
    } else {
      tabRegister?.classList.add("active");
      tabLogin?.classList.remove("active");
      tabRegister?.setAttribute("aria-selected", "true");
      tabLogin?.setAttribute("aria-selected", "false");
      if (registerForm) registerForm.hidden = false;
      if (loginForm) loginForm.hidden = true;
      if (authLanding && !authLanding.hidden) byId("register-name")?.focus();
    }
  }

  if (authOpenBtn) {
    authOpenBtn.addEventListener("click", () => showAuthLanding("login"));
  }

  if (tabLogin) tabLogin.addEventListener("click", () => switchAuthTab("login"));
  if (tabRegister) tabRegister.addEventListener("click", () => switchAuthTab("register"));
  if (switchToRegister) switchToRegister.addEventListener("click", () => switchAuthTab("register"));
  if (switchToLogin) switchToLogin.addEventListener("click", () => switchAuthTab("login"));

  // Toggle user profile dropdown
  if (userProfileBtn) {
    userProfileBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const isHidden = userDropdown.hidden;
      userDropdown.hidden = !isHidden;
      userProfileBtn.setAttribute("aria-expanded", String(isHidden));
    });
  }

  // Close dropdown on click outside
  document.addEventListener("click", (e) => {
    if (userDropdown && !userDropdown.hidden && !userProfileMenu?.contains(e.target)) {
      userDropdown.hidden = true;
      userProfileBtn?.setAttribute("aria-expanded", "false");
    }
  });

  if (dropdownWatchlistBtn) {
    dropdownWatchlistBtn.addEventListener("click", () => {
      userDropdown.hidden = true;
      userProfileBtn?.setAttribute("aria-expanded", "false");
      tabWatchlist?.click();
      byId("library-section")?.scrollIntoView({ behavior: "smooth" });
    });
  }

  if (dropdownTasteBtn) {
    dropdownTasteBtn.addEventListener("click", () => {
      userDropdown.hidden = true;
      userProfileBtn?.setAttribute("aria-expanded", "false");
      byId("curator-section")?.scrollIntoView({ behavior: "smooth" });
    });
  }

  function resetRecommendationsAndFiltersUI() {
    const tasteSummaryBox = byId("taste-summary-container");
    if (tasteSummaryBox) {
      tasteSummaryBox.hidden = true;
      tasteSummaryBox.replaceChildren();
    }
    byId("recommendation-results")?.replaceChildren();
    setStatus("recommend-status", "");
    setStatus("search-status", "");
    if (byId("mood")) byId("mood").value = "";
    if (byId("preferred-genre")) byId("preferred-genre").value = "";
    if (byId("preferred-language")) byId("preferred-language").value = "";
    if (byId("recommendation-request")) byId("recommendation-request").value = "";
    if (byId("taste-movie-search")) byId("taste-movie-search").value = "";
    if (byId("library-filter-input")) byId("library-filter-input").value = "";
    if (byId("genre-filter")) byId("genre-filter").value = "";
    if (byId("language-filter")) byId("language-filter").value = "";
    if (byId("rating-filter")) byId("rating-filter").value = "0";
    if (byId("sort-filter")) byId("sort-filter").value = "for_you";
    state.activeFilterTab = "all";
    tabAll?.classList.add("active");
    tabWatchlist?.classList.remove("active");
  }

  function clearUserSessionState() {
    clearTimeout(syncDebounceTimer);
    state.user = null;
    state.movies.clear();
    state.watchlist = new Set();
    state.likedMovies = new Set();
    state.watchHistory = [];
    state.activeMovieId = null;
    state.spotlightMovieId = null;
    resetRecommendationsAndFiltersUI();
    updateWatchlistBadges();
    updateTasteSelectionUI();
    populateFilters();
    renderSpotlight();
    renderMovies();
    updateUserAuthUI();
  }

  async function applyAuthenticatedUser(user, options = {}) {
    const { triggerAutoRecommend = false } = options;
    clearTimeout(syncDebounceTimer);

    state.user = user;
    state.watchlist = new Set(Array.isArray(user.watchlist) ? user.watchlist : []);
    state.likedMovies = new Set(Array.isArray(user.liked_movies) ? user.liked_movies : []);
    state.watchHistory = Array.isArray(user.watch_history) ? user.watch_history : [];

    // Persist to this user's own localStorage scope without syncing back to server
    saveWatchlist(state.watchlist, true);
    saveLikedMovies(state.likedMovies, true);
    saveWatchHistory(state.watchHistory, true);
    resetRecommendationsAndFiltersUI();

    updateWatchlistBadges();
    updateUserAuthUI();
    await loadMovies();

    if (triggerAutoRecommend && (state.likedMovies.size > 0 || state.watchHistory.length > 0)) {
      const selectedList = [...state.likedMovies];
      const watchedTitles = state.watchHistory.map((m) => m.title);
      const topGenres = getWatchHistoryGenres().map((g) => g.genre);
      executeRecommendation(
        {
          selected_movies: selectedList,
          watch_history: watchedTitles,
          watch_history_genres: topGenres,
          mood: "",
          genre: "",
          language: "",
          request: "",
        },
        `Curating personalized movies for ${user.name}...`,
        null,
        { scrollToSection: false, showSuccessToast: false }
      );
    }
  }

  // Sign In submit handler
  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = (byId("login-email")?.value || "").trim();
      const password = byId("login-password")?.value || "";
      const submitBtn = byId("login-submit-btn");

      if (!email || !password) {
        return setStatus("login-status", "Please enter both email and password.", "error");
      }

      setButtonBusy(submitBtn, true, "Signing in...");
      setStatus("login-status", "");

      try {
        const data = await fetchJson("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });

        clearGuestStorage();
        await applyAuthenticatedUser(data.user, { triggerAutoRecommend: true });
        showAppShell();
        loginForm.reset();
        showToast(data.message || `Welcome back, ${state.user.name}!`, "success");
      } catch (err) {
        setStatus("login-status", err.message, "error");
      } finally {
        setButtonBusy(submitBtn, false);
      }
    });
  }

  // Sign Up / Register submit handler
  if (registerForm) {
    registerForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = (byId("register-name")?.value || "").trim();
      const email = (byId("register-email")?.value || "").trim();
      const password = byId("register-password")?.value || "";
      const submitBtn = byId("register-submit-btn");

      if (!name || name.length < 2) {
        return setStatus("register-status", "Please enter your name (at least 2 characters).", "error");
      }
      if (!email) {
        return setStatus("register-status", "Please enter a valid email address.", "error");
      }
      if (!password || password.length < 6) {
        return setStatus("register-status", "Password must be at least 6 characters long.", "error");
      }

      setButtonBusy(submitBtn, true, "Creating account...");
      setStatus("register-status", "");

      // Snapshot any guest preferences selected in this logged-out session
      const guestWatchlist = new Set(state.watchlist);
      const guestLiked = new Set(state.likedMovies);
      const guestHistory = [...state.watchHistory];
      const guestLibraryIds = [...state.movies.keys()];

      try {
        const data = await fetchJson("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, email, password }),
        });

        clearGuestStorage();
        state.user = data.user;
        state.watchlist = guestWatchlist;
        state.likedMovies = guestLiked;
        state.watchHistory = guestHistory;
        saveWatchlist(state.watchlist, true);
        saveLikedMovies(state.likedMovies, true);
        saveWatchHistory(state.watchHistory, true);
        resetRecommendationsAndFiltersUI();

        if (guestWatchlist.size || guestLiked.size || guestHistory.length || guestLibraryIds.length) {
          await fetchJson("/api/auth/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              watchlist: [...state.watchlist],
              liked_movies: [...state.likedMovies],
              watch_history: state.watchHistory,
              library_movies: guestLibraryIds,
            }),
          }).catch(() => {});
        }

        updateWatchlistBadges();
        updateUserAuthUI();
        await loadMovies();
        showAppShell();
        registerForm.reset();
        showToast(data.message || `Welcome to CinePass, ${state.user.name}!`, "success");
      } catch (err) {
        setStatus("register-status", err.message, "error");
      } finally {
        setButtonBusy(submitBtn, false);
      }
    });
  }

  // Logout handler
  if (authLogoutBtn) {
    authLogoutBtn.addEventListener("click", async () => {
      try {
        await fetchJson("/api/auth/logout", { method: "POST" });
        clearGuestStorage();
        clearUserSessionState();
        showAuthLanding("login");
        showToast("Signed out successfully.");
      } catch (err) {
        showToast(err.message || "Could not sign out.");
      }
    });
  }

  // Check initial authentication state
  async function initAuth() {
    try {
      const data = await fetchJson("/api/auth/me");
      if (data && data.user) {
        showAppShell();
        await applyAuthenticatedUser(data.user, { triggerAutoRecommend: true });
        return;
      }
    } catch (e) {
      console.warn("initAuth check error:", e);
    }
    updateUserAuthUI();
    showAuthLanding("login");
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!byId("movie-modal").hidden) closeModal();
      if (userDropdown && !userDropdown.hidden) {
        userDropdown.hidden = true;
        userProfileBtn?.setAttribute("aria-expanded", "false");
      }
    }
  });

  // Initialize
  updateWatchlistBadges();
  checkStats();
  initAuth();
})();
