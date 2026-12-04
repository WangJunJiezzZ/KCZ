const seekStep = 5;
const holdDelay = 450;
const holdSeekInterval = 450;
const moveTolerance = 12;

export function bindPlayerControls({ dialog, stage, video, feedback, isReady }) {
  let hold;
  let feedbackTimer;
  let lastKeySeek = -Infinity;
  let suppressTap = false;

  function showFeedback(text, duration = 0) {
    clearTimeout(feedbackTimer);
    feedback.textContent = text;
    feedback.hidden = !text;
    if (duration) feedbackTimer = setTimeout(() => { feedback.hidden = true; }, duration);
  }

  function seekBy(seconds) {
    const { currentTime, duration, seekable } = video;
    const start = seekable.length ? seekable.start(0) : 0;
    const end = seekable.length ? seekable.end(seekable.length - 1) : duration;
    if (!Number.isFinite(end)) return false;
    const target = Math.min(end, Math.max(start, currentTime + seconds));
    if (Math.abs(target - currentTime) < 0.01) return false;
    video.currentTime = target;
    return true;
  }

  function stopHold() {
    if (!hold) return;
    clearTimeout(hold.delay);
    clearInterval(hold.repeat);
    if (hold.rate !== undefined) video.playbackRate = hold.rate;
    const started = hold.started;
    hold = undefined;
    if (started) showFeedback('');
  }

  function reset() {
    stopHold();
    showFeedback('');
    lastKeySeek = -Infinity;
    suppressTap = false;
  }

  document.addEventListener('keydown', event => {
    const offset = event.key === 'ArrowLeft' ? -seekStep : event.key === 'ArrowRight' ? seekStep : 0;
    if (!offset || !dialog.open || !isReady() || event.defaultPrevented ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.target.closest?.('input, textarea, select, [contenteditable], [role="slider"]')) return;
    event.preventDefault();
    const now = performance.now();
    if (event.repeat && (video.seeking || now - lastKeySeek < 250)) return;
    if (seekBy(offset)) {
      lastKeySeek = now;
      showFeedback(offset < 0 ? '后退 5 秒' : '快进 5 秒', 900);
    }
  }, true);

  stage.addEventListener('pointerdown', event => {
    suppressTap = false;
    if (event.pointerType !== 'touch' || !event.isPrimary || event.target !== video ||
        !isReady() || !stage.classList.contains('has-frame')) return;
    stopHold();
    const rect = video.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    if ((x > .35 && x < .65) || rect.bottom - event.clientY < Math.min(56, rect.height / 3)) return;
    const offset = x < .5 ? -seekStep : seekStep;
    const active = hold = { id: event.pointerId, x: event.clientX, y: event.clientY };
    active.delay = setTimeout(() => {
      if (hold !== active || !isReady() || !dialog.open) return;
      active.started = true;
      if (offset > 0 && !video.paused && video.playbackRate < 2) {
        active.rate = video.playbackRate;
        video.playbackRate = 2;
        showFeedback('2× 快进');
        return;
      }
      showFeedback(offset < 0 ? '快退' : '快进');
      const skip = () => {
        if (isReady() && !video.seeking) seekBy(offset);
      };
      skip();
      active.repeat = setInterval(skip, holdSeekInterval);
    }, holdDelay);
  }, true);

  window.addEventListener('pointermove', event => {
    if (event.pointerId === hold?.id && !hold.started &&
        Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > moveTolerance) stopHold();
  }, { capture: true, passive: true });

  function endTouch(event) {
    if (event.pointerId !== hold?.id) return;
    suppressTap = event.type === 'pointerup' && hold.started;
    stopHold();
  }

  window.addEventListener('pointerup', endTouch, true);
  window.addEventListener('pointercancel', endTouch, true);
  stage.addEventListener('contextmenu', event => {
    if (hold) event.preventDefault();
  }, true);
  stage.addEventListener('click', event => {
    if (!suppressTap || event.target !== video) return;
    suppressTap = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  window.addEventListener('blur', reset);
  window.addEventListener('pagehide', reset);
  document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); });
  return reset;
}
