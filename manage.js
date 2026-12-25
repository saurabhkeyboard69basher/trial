(function () {
  const metaCsrf = document.querySelector('meta[name="csrf-token"]');
  const csrfToken = metaCsrf ? metaCsrf.getAttribute('content') || '' : '';

  const uploadForm = document.getElementById('uploadForm');
  if (uploadForm) {
    uploadForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = document.getElementById('videoTitle').value.trim();
      const category = document.getElementById('videoCategory').value.trim();
      const description = document.getElementById('videoDescription').value.trim();
      const file = document.getElementById('videoFile').files[0];
      const status = document.getElementById('uploadStatus');
      const submitBtn = uploadForm.querySelector('button[type="submit"]');
      if (!file) return;

      const lowerName = file.name.toLowerCase();
      if (!/\.(mp4|webm|ogg)$/i.test(lowerName)) {
        status.style.color = '#f87171';
        status.textContent = 'Only .mp4, .webm, or .ogg video files are allowed.';
        return;
      }

      if (submitBtn) submitBtn.disabled = true;
      status.style.color = '#ff9000';
      status.textContent = 'Uploading (verifying format and streaming to disk)... please wait.';
      try {
        const res = await fetch(
          '/api/upload?title=' +
            encodeURIComponent(title) +
            '&category=' +
            encodeURIComponent(category) +
            '&description=' +
            encodeURIComponent(description) +
            '&filename=' +
            encodeURIComponent(file.name),
          {
            method: 'POST',
            headers: { 'X-CSRF-Token': csrfToken },
            body: file,
          }
        );
        const data = await res.json();
        if (data.success) {
          status.style.color = '#4ade80';
          status.textContent = 'Uploaded! Reloading...';
          location.reload();
        } else {
          status.style.color = '#f87171';
          status.textContent = data.error || 'Upload failed.';
          if (submitBtn) submitBtn.disabled = false;
        }
      } catch (_) {
        status.style.color = '#f87171';
        status.textContent = 'Upload request failed.';
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  document.querySelectorAll('.caption-upload-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const videoId = form.dataset.videoId;
      const label = form.querySelector('input[name="label"]').value.trim();
      const file = form.querySelector('input[name="captionFile"]').files[0];
      const btn = form.querySelector('button[type="submit"]');
      if (!file || !label) return;
      if (!/\.(vtt|srt)$/i.test(file.name.toLowerCase())) {
        alert('Only .vtt or .srt caption files are allowed.');
        return;
      }
      if (btn) btn.disabled = true;
      try {
        const res = await fetch(
          '/api/caption-upload?videoId=' +
            encodeURIComponent(videoId) +
            '&label=' +
            encodeURIComponent(label) +
            '&filename=' +
            encodeURIComponent(file.name),
          {
            method: 'POST',
            headers: { 'X-CSRF-Token': csrfToken },
            body: file,
          }
        );
        const data = await res.json();
        if (data.success) location.reload();
        else {
          alert(data.error || 'Caption upload failed');
          if (btn) btn.disabled = false;
        }
      } catch (_) {
        alert('Caption upload failed');
        if (btn) btn.disabled = false;
      }
    });
  });
})();
