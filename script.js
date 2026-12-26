// Match each video box to the exact natural video frame aspect ratio & count homepage plays
document.querySelectorAll(".video-media-box video").forEach((video) => {
  const syncAspectRatio = () => {
    if (video.videoWidth && video.videoHeight && video.parentElement) {
      video.parentElement.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    }
  };
  video.addEventListener("loadedmetadata", syncAspectRatio);
  if (video.readyState >= 1) syncAspectRatio();

  const card = video.closest(".video-card");
  if (card && card.querySelector(".watch-btn") && video.dataset.videoId) {
    video.addEventListener(
      "play",
      () => {
        fetch("/api/view", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: Number(video.dataset.videoId) }),
          keepalive: true,
        }).catch(() => {});
      },
      { once: true }
    );
  }
});

// WebVTT parser & cache for selectable captions + interactive transcript
const vttCache = new Map();

function parseVttTime(ts) {
  const parts = ts.trim().replace(",", ".").split(":");
  if (parts.length === 3) {
    const val = Number(parts[0]) * 3600 + Number(parts[1]) * 60 + parseFloat(parts[2]);
    return Number.isFinite(val) ? val : NaN;
  }
  if (parts.length === 2) {
    const val = Number(parts[0]) * 60 + parseFloat(parts[1]);
    return Number.isFinite(val) ? val : NaN;
  }
  return NaN;
}

function formatCueTime(sec) {
  if (!Number.isFinite(sec)) return "00:00";
  const s = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function parseVtt(raw) {
  const clean = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
  const blocks = clean.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    const timingIdx = lines.findIndex((l) => l.includes("-->"));
    if (timingIdx === -1) continue;
    const [startRaw, endRaw] = lines[timingIdx].split("-->");
    const start = parseVttTime(startRaw);
    const end = parseVttTime((endRaw || "").trim().split(/\s+/)[0]);
    const text = lines.slice(timingIdx + 1).join("\n").trim();
    if (text && Number.isFinite(start) && Number.isFinite(end)) {
      cues.push({ start, end, text });
    }
  }
  return cues;
}

async function loadVttCues(url) {
  if (!url) return [];
  if (vttCache.has(url)) return vttCache.get(url);
  const res = await fetch(url);
  if (!res.ok) return [];
  const cues = parseVtt(await res.text());
  vttCache.set(url, cues);
  return cues;
}

document.querySelectorAll(".video-card").forEach((card) => {
  const mediaBox = card.querySelector(".video-media-box");
  const video = card.querySelector("video");
  const overlay = card.querySelector(".caption-overlay");
  const select = card.querySelector(".caption-select");
  const toggleBtn = card.querySelector(".transcript-toggle-btn");
  const fullBtn = card.querySelector(".fullscreen-box-btn");
  const panel = card.querySelector(".transcript-panel");
  const searchInput = card.querySelector(".transcript-search");
  const listEl = card.querySelector(".transcript-list");
  if (!video || !select) return;

  let activeCues = [];
  let captionsEnabled = false;
  let transcriptCues = [];
  let activeIndex = -1;
  let activeTrackIndex = -1;

  function renderTranscriptList(cues, filterText = "") {
    if (!listEl) return;
    const q = filterText.trim().toLowerCase();
    const filtered = cues
      .map((c, idx) => ({ ...c, idx }))
      .filter((c) => !q || c.text.toLowerCase().includes(q));

    if (filtered.length === 0) {
      listEl.innerHTML = '<p class="transcript-empty">No matching transcript lines.</p>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (const cue of filtered) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "transcript-cue" + (cue.idx === activeIndex ? " active" : "");
      btn.dataset.idx = String(cue.idx);

      const timeSpan = document.createElement("span");
      timeSpan.className = "cue-time";
      timeSpan.textContent = formatCueTime(cue.start);

      const textSpan = document.createElement("span");
      textSpan.textContent = cue.text;

      btn.appendChild(timeSpan);
      btn.appendChild(textSpan);
      btn.addEventListener("click", () => {
        video.currentTime = cue.start + 0.01;
        video.play();
      });
      frag.appendChild(btn);
    }
    listEl.innerHTML = "";
    listEl.appendChild(frag);
  }

  function syncNativeTextTrack() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    const isNativeVideoFullscreen = fsEl === video;
    if (!video.textTracks) return;

    for (let i = 0; i < video.textTracks.length; i++) {
      if (captionsEnabled && i === activeTrackIndex) {
        video.textTracks[i].mode = isNativeVideoFullscreen ? "showing" : "hidden";
      } else {
        video.textTracks[i].mode = "disabled";
      }
    }
  }

  async function selectTrack(url) {
    if (!url) {
      captionsEnabled = false;
      activeCues = [];
      activeTrackIndex = -1;
      syncNativeTextTrack();
      if (overlay) {
        overlay.textContent = "";
        overlay.hidden = true;
      }
      // Keep default transcript loaded from first available option if panel is opened
      const firstTrack = Array.from(select.options).find((o) => o.value);
      if (firstTrack && transcriptCues.length === 0) {
        transcriptCues = await loadVttCues(firstTrack.value);
        renderTranscriptList(transcriptCues, searchInput ? searchInput.value : "");
      }
      return;
    }

    captionsEnabled = true;
    activeTrackIndex = select.selectedIndex - 1;
    const cues = await loadVttCues(url);
    activeCues = cues;
    transcriptCues = cues;
    syncNativeTextTrack();
    renderTranscriptList(transcriptCues, searchInput ? searchInput.value : "");
    if (panel) {
      panel.hidden = false;
      if (toggleBtn) toggleBtn.classList.add("active");
    }
    syncPlaybackCue();
  }

  function syncPlaybackCue() {
    const t = video.currentTime;
    const cuesToSearch = captionsEnabled ? activeCues : transcriptCues;
    const idx = cuesToSearch.findIndex((c) => t >= c.start && t <= c.end);

    if (overlay) {
      if (captionsEnabled && idx !== -1) {
        overlay.textContent = cuesToSearch[idx].text;
        overlay.hidden = false;
      } else {
        overlay.textContent = "";
        overlay.hidden = true;
      }
    }

    if (idx !== activeIndex) {
      activeIndex = idx;
      if (listEl) {
        listEl.querySelectorAll(".transcript-cue.active").forEach((el) => el.classList.remove("active"));
        if (idx !== -1) {
          const activeBtn = listEl.querySelector(`.transcript-cue[data-idx="${idx}"]`);
          if (activeBtn) {
            activeBtn.classList.add("active");
            if (panel && !panel.hidden) {
              activeBtn.scrollIntoView({ block: "nearest" });
            }
          }
        }
      }
    }
  }

  select.addEventListener("change", () => {
    selectTrack(select.value);
  });

  if (toggleBtn && panel) {
    toggleBtn.addEventListener("click", async () => {
      const opening = panel.hidden;
      panel.hidden = !opening;
      toggleBtn.classList.toggle("active", opening);
      if (opening && transcriptCues.length === 0) {
        const trackUrl = select.value || (Array.from(select.options).find((o) => o.value) || {}).value;
        if (trackUrl) {
          transcriptCues = await loadVttCues(trackUrl);
          renderTranscriptList(transcriptCues, searchInput ? searchInput.value : "");
          syncPlaybackCue();
        }
      }
    });
  }

  if (searchInput) {
    let searchTimer = null;
    searchInput.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        renderTranscriptList(transcriptCues, searchInput.value);
      }, 60);
    });
  }

  video.addEventListener("timeupdate", syncPlaybackCue);
  video.addEventListener("seeked", syncPlaybackCue);
  document.addEventListener("fullscreenchange", syncNativeTextTrack);
  document.addEventListener("webkitfullscreenchange", syncNativeTextTrack);

  if (fullBtn && mediaBox) {
    fullBtn.addEventListener("click", () => {
      const isFs = document.fullscreenElement || document.webkitFullscreenElement;
      if (isFs) {
        if (document.exitFullscreen) document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } else if (mediaBox.requestFullscreen) {
        mediaBox.requestFullscreen();
      } else if (mediaBox.webkitRequestFullscreen) {
        mediaBox.webkitRequestFullscreen();
      }
    });
  }

  // Initialize transcript immediately if panel starts visible (e.g., on /watch page)
  if (panel && !panel.hidden) {
    const trackUrl = select.value || (Array.from(select.options).find((o) => o.value) || {}).value;
    if (trackUrl) {
      loadVttCues(trackUrl).then((cues) => {
        transcriptCues = cues;
        renderTranscriptList(transcriptCues);
      });
    }
  }
});

function updateReactionButtons(id, likes, unlikes, liked, disliked) {
  document.querySelectorAll(".likes-count-" + id).forEach((el) => {
    el.innerText = likes;
  });

  document.querySelectorAll(".unlikes-count-" + id).forEach((el) => {
    el.innerText = unlikes;
  });

  document.querySelectorAll('.like-btn[data-id="' + id + '"]').forEach((btn) => {
    const label = btn.querySelector(".like-label");
    btn.classList.toggle("is-liked", Boolean(liked));
    if (label) label.innerText = liked ? "Liked" : "Like";
  });

  document.querySelectorAll('.unlike-btn[data-id="' + id + '"]').forEach((btn) => {
    const label = btn.querySelector(".unlike-label");
    btn.classList.toggle("is-disliked", Boolean(disliked));
    if (label) label.innerText = disliked ? "Unliked" : "Unlike";
  });
}

const reactionInFlight = new Set();

function readReactionState(id) {
  const likeBtn = document.querySelector('.like-btn[data-id="' + id + '"]');
  const unlikeBtn = document.querySelector('.unlike-btn[data-id="' + id + '"]');
  const likesEl = document.querySelector(".likes-count-" + id);
  const unlikesEl = document.querySelector(".unlikes-count-" + id);
  return {
    likes: likesEl ? parseInt(likesEl.innerText, 10) || 0 : 0,
    unlikes: unlikesEl ? parseInt(unlikesEl.innerText, 10) || 0 : 0,
    liked: likeBtn ? likeBtn.classList.contains("is-liked") : false,
    disliked: unlikeBtn ? unlikeBtn.classList.contains("is-disliked") : false,
  };
}

// Unique per-user Like handler with instant optimistic feedback (< 16ms)
document.querySelectorAll(".like-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const id = btn.dataset.id;
    if (reactionInFlight.has(id)) return;
    const prev = readReactionState(id);
    if (!prev.liked) {
      updateReactionButtons(
        id,
        prev.likes + 1,
        prev.disliked ? Math.max(0, prev.unlikes - 1) : prev.unlikes,
        true,
        false
      );
    }
    reactionInFlight.add(id);
    fetch("/api/like", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: Number(id) }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (data && data.success) {
          updateReactionButtons(id, data.likes, data.unlikes, data.liked, data.disliked);
        } else {
          updateReactionButtons(id, prev.likes, prev.unlikes, prev.liked, prev.disliked);
        }
      })
      .catch(() => {
        updateReactionButtons(id, prev.likes, prev.unlikes, prev.liked, prev.disliked);
      })
      .finally(() => {
        reactionInFlight.delete(id);
      });
  });
});

// Unlike handler with instant optimistic feedback (< 16ms)
document.querySelectorAll(".unlike-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const id = btn.dataset.id;
    if (reactionInFlight.has(id)) return;
    const prev = readReactionState(id);
    if (prev.liked) {
      updateReactionButtons(id, Math.max(0, prev.likes - 1), prev.unlikes, false, false);
    } else if (!prev.disliked) {
      updateReactionButtons(id, prev.likes, prev.unlikes + 1, false, true);
    }
    reactionInFlight.add(id);
    fetch("/api/unlike", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: Number(id) }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (data && data.success) {
          updateReactionButtons(id, data.likes, data.unlikes, data.liked, data.disliked);
        } else {
          updateReactionButtons(id, prev.likes, prev.unlikes, prev.liked, prev.disliked);
        }
      })
      .catch(() => {
        updateReactionButtons(id, prev.likes, prev.unlikes, prev.liked, prev.disliked);
      })
      .finally(() => {
        reactionInFlight.delete(id);
      });
  });
});

// Public Comments live submission handler
document.querySelectorAll(".comment-form").forEach((form) => {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const videoId = Number(form.dataset.id);
    const authorInput = form.querySelector('input[name="author"]');
    const textInput = form.querySelector('textarea[name="text"]');
    const submitBtn = form.querySelector('button[type="submit"]');
    const author = authorInput.value.trim() || "Anonymous";
    const text = textInput.value.trim();
    if (!text) return;

    const origBtnText = submitBtn ? submitBtn.textContent : "Post Comment";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Posting...";
    }

    fetch("/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ videoId, author, text }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (data && data.success) {
          document.querySelectorAll(".comments-list-" + videoId).forEach((list) => {
            const empty = list.querySelector(".comment-empty");
            if (empty) empty.remove();

            const item = document.createElement("div");
            item.className = "comment-item";
            const strong = document.createElement("strong");
            strong.textContent = data.comment.author;
            const time = document.createElement("span");
            time.className = "comment-time";
            time.textContent = data.comment.created_at;
            const p = document.createElement("p");
            p.textContent = data.comment.text;
            item.appendChild(strong);
            item.appendChild(time);
            item.appendChild(p);
            list.appendChild(item);
            list.scrollTop = list.scrollHeight;
          });

          document.querySelectorAll(".comments-count-" + videoId).forEach((el) => {
            el.innerText = data.totalComments;
          });

          textInput.value = "";
        }
      })
      .finally(() => {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = origBtnText;
        }
      });
  });
});

// Festive Christmas & New Year Exit-Intent Popup Controller
(function () {
  const modal = document.getElementById("exitHolidayModal");
  if (!modal) return;
  const closeBtn = document.getElementById("exitModalClose");
  const dismissBtn = document.getElementById("exitModalDismiss");
  const STORAGE_KEY = "cornhub_exit_banner_shown";
  let armTime = Date.now() + 800;
  let maxScrollY = 0;

  function showExitBanner() {
    if (!modal.hidden) return;
    try {
      if (sessionStorage.getItem(STORAGE_KEY) === "1") return;
      sessionStorage.setItem(STORAGE_KEY, "1");
    } catch (_) {}
    modal.hidden = false;
  }

  function hideExitBanner() {
    modal.hidden = true;
  }

  if (closeBtn) closeBtn.addEventListener("click", hideExitBanner);
  if (dismissBtn) dismissBtn.addEventListener("click", hideExitBanner);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) hideExitBanner();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.hidden) hideExitBanner();
  });

  // Automatically appear 5 seconds after entering the website (once per session)
  setTimeout(showExitBanner, 5000);

  // Desktop exit-intent: pointer moves upward out of top viewport edge
  document.documentElement.addEventListener("mouseleave", (e) => {
    if (Date.now() < armTime) return;
    if (e.clientY <= 24) {
      showExitBanner();
    }
  });
  document.addEventListener("mouseout", (e) => {
    if (Date.now() < armTime) return;
    const related = e.relatedTarget || e.toElement;
    if (!related && e.clientY <= 20) {
      showExitBanner();
    }
  });

  // Tab switch / minimize exit-intent fallback
  document.addEventListener("visibilitychange", () => {
    if (Date.now() < armTime) return;
    if (document.visibilityState === "hidden") {
      showExitBanner();
    }
  });

  // Mobile upward scroll-to-exit intent fallback (scrolled past 260px then jumps back to top)
  window.addEventListener(
    "scroll",
    () => {
      const y = window.scrollY || 0;
      if (y > maxScrollY) maxScrollY = y;
      if (Date.now() >= armTime && maxScrollY > 260 && y <= 15) {
        showExitBanner();
      }
    },
    { passive: true }
  );
})();
