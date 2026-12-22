// Match each video box to the exact natural video frame aspect ratio
document.querySelectorAll(".video-media-box video").forEach((video) => {
  const syncAspectRatio = () => {
    if (video.videoWidth && video.videoHeight && video.parentElement) {
      video.parentElement.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    }
  };
  video.addEventListener("loadedmetadata", syncAspectRatio);
  if (video.readyState >= 1) syncAspectRatio();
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

// Unique per-user Like handler
document.querySelectorAll(".like-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const id = btn.dataset.id;
    fetch("/api/like", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: Number(id) }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (data.success) {
          updateReactionButtons(id, data.likes, data.unlikes, data.liked, data.disliked);
        }
      });
  });
});

// Unlike handler (undoes a like if liked, otherwise registers 1 unique unlike/dislike per user)
document.querySelectorAll(".unlike-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const id = btn.dataset.id;
    fetch("/api/unlike", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: Number(id) }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (data.success) {
          updateReactionButtons(id, data.likes, data.unlikes, data.liked, data.disliked);
        }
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
    const author = authorInput.value.trim() || "Anonymous";
    const text = textInput.value.trim();
    if (!text) return;

    fetch("/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ videoId, author, text }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (data.success) {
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
      });
  });
});
