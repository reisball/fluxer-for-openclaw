// The caller identifies the newly opened target. Never enumerate or navigate tabs.
export async function paint(page, color) {
  try {
    await page.evaluate((color) => {
      const { document, location } = globalThis;
      if (location.href !== "about:blank" || !["blue", "orange"].includes(color) ||
          document.head.hasChildNodes()) throw new Error();
      const { body } = document;
      if (body.hasChildNodes()) {
        const canvas = body.firstChild;
        if (canvas.nextSibling || !canvas.matches("canvas[data-share-pattern]")) throw new Error();
        canvas.dataset.sharePattern = color;
        canvas.dispatchEvent(new globalThis.Event("repaint"));
        return;
      }

      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 720;
      canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%";
      canvas.dataset.sharePattern = color;
      const ctx = canvas.getContext("2d");
      body.append(canvas);

      // Wide flanks tolerate letterboxing and compression. A frozen picture
      // re-encoded with fresh timestamps must not count as a moving share.
      let tick = false;
      function draw() {
        tick = !tick;
        ctx.fillStyle = tick ? "white" : "black";
        ctx.fillRect(0, 0, 640, 720);
        ctx.fillStyle = tick ? "black" : "white";
        ctx.fillRect(640, 0, 640, 720);
        ctx.fillStyle = canvas.dataset.sharePattern === "blue" ? "#2070ff" : "#ff8010";
        ctx.fillRect(480, 0, 320, 720);
      }
      canvas.addEventListener("repaint", draw);
      draw();
      setInterval(draw, 300);
    }, color);
  } catch {
    throw new Error("Cannot paint share fixture");
  }
}

export async function sample(page, color, resolution = "720p") {
  try {
    return await page.evaluate(({ color, resolution }) => {
      if (!["720p", "1080p"].includes(resolution)) throw new Error();
      const scale = resolution === "1080p" ? 1.5 : 1;
      const { document } = globalThis;
      const visible = () => Array.from(document.querySelectorAll("video")).filter((v) => {
        const { width, height } = v.getBoundingClientRect();
        return width > 0 && height > 0 &&
          v.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      });
      const [video] = visible();
      const stream = video.srcObject;
      const [track] = stream.getVideoTracks();
      function valid() {
        const players = visible();
        const tracks = stream.getVideoTracks();
        return players.length === 1 && players[0] === video && video.srcObject === stream &&
          tracks.length === 1 && tracks[0] === track && track.readyState === "live" &&
          track.enabled && !track.muted && track.id && !stream.getAudioTracks().length &&
          !video.paused && video.readyState >= 2 && video.videoWidth === 1280 * scale && video.videoHeight === 720 * scale;
      }
      if (!valid() || !["blue", "orange"].includes(color)) throw new Error();

      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      function pixel(x) {
        ctx.drawImage(video, x * scale, 360 * scale, 1, 1, 0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data;
      }

      return new Promise((resolve, reject) => {
        let id, frames = 0, start, first, last = -Infinity, previous, changes = 0;
        function stop(result) {
          clearTimeout(timer);
          video.cancelVideoFrameCallback(id);
          if (result) resolve(result);
          else reject(new Error());
        }
        const timer = setTimeout(() => stop(), 6000);
        function frame(now, { mediaTime }) {
          try {
            if (!valid() || !Number.isFinite(mediaTime) || mediaTime <= last) return stop();
            const [r, g, b] = pixel(640);
            const matches = color === "blue" ? b > r + 60 && b > g + 35 : r > g + 45 && g > b + 35;
            if (!matches) return stop();
            const contrast = pixel(384)[1] - pixel(896)[1];
            if (Math.abs(contrast) < 150) return stop();
            const tick = contrast > 0;
            if (!frames) {
              start = now;
              first = mediaTime;
            } else if (tick !== previous) changes++;
            previous = tick;
            frames++;
            last = mediaTime;
            const ms = (last - first) * 1000;
            if (frames >= 3 && changes >= 2 && now - start >= 1200 && ms >= 1200) {
              return stop({ frames, ms: Math.round(ms), trackId: track.id });
            }
            id = video.requestVideoFrameCallback(frame);
          } catch {
            stop();
          }
        }
        id = video.requestVideoFrameCallback(frame);
      });
    }, { color, resolution });
  } catch {
    throw new Error("Share video not verified");
  }
}
