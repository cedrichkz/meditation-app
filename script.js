const TOTAL = 300; // seconds
const FADE = 5;   // seconds
const playBtn = document.getElementById('playBtn');
const icon = document.getElementById('icon');
const timeEl = document.getElementById('time');
const subEl = document.getElementById('sub');
const ring = document.getElementById('ring');
const CIRC = 2 * Math.PI * 112;
const SILENT_VOLUME = 0.0001; // practically silent; exponential fades cannot reach 0
const iconPause = '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
const iconPlay = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';

let ctx, master, rainGain, rainSource, highpassFilter, lowpassFilter;
let running = false, startTime = 0, rafId = null, endTimer = null;

/**
 * Formats a duration in seconds as a "m:ss" clock string.
 * Fractions are rounded up and negative values are treated as 0.
 *
 * @param {number} fractionalSeconds - Duration in seconds, may have decimals (e.g. 89.4).
 * @returns {string} The formatted time, e.g. 89.4 -> "1:30".
 */
function formatSecondsToClock(fractionalSeconds){
  const wholeSeconds = Math.max(0, Math.ceil(fractionalSeconds));
  const minutes = Math.floor(wholeSeconds/60);
  const seconds = wholeSeconds%60;
  return minutes + ':' + String(seconds).padStart(2,'0');
}

/**
 * Creates a mono audio buffer filled with soft, low-pitched ("brown-ish") noise.
 * Used as the base for the rain sound.
 *
 * @param {number} durationInSeconds - Length of the noise in seconds.
 * @returns {AudioBuffer} The buffer containing the generated noise.
 */
function makeNoiseBuffer(durationInSeconds){
  const channelCount = 1;
  const smoothing = 0.02; // lower = deeper, softer noise
  const volumeBoost = 3.2; // smoothing makes the noise quieter, so turn it back up

  const sampleRate = ctx.sampleRate; // samples per second
  const sampleCount = sampleRate * durationInSeconds;
  const noiseBuffer = ctx.createBuffer(channelCount, sampleCount, sampleRate);
  const samples = noiseBuffer.getChannelData(0);

  let previousValue = 0;
  for(let i = 0; i < samples.length; i++){
    const whiteNoise = Math.random() * 2 - 1; // random value between -1 and 1
    // Move only slightly away from the previous value, which gives the noise more body
    const smoothedValue = (previousValue + smoothing * whiteNoise) / (1 + smoothing);
    samples[i] = smoothedValue * volumeBoost;
    previousValue = smoothedValue;
  }
  return noiseBuffer;
}

/**
 * Plays a bell-like "bong" by blending four tones that fade out together.
 *
 * @param {number} startAt - When to play the bong, in seconds on the audio clock.
 * @param {number} volume - Peak volume of the loudest tone (0 to 1).
 * @returns {void}
 */
function playBong(startAt, volume){
  const baseFrequency = 220; // pitch of the lowest tone, in Hz
  const pitchMultipliers = [1, 2.01, 3.2, 4.8]; // pitch of each tone, relative to the base
  const toneVolumes = [1, 0.5, 0.28, 0.14]; // higher tones are quieter
  const fadeInSeconds = 0.02;
  const fadeOutEndSeconds = 3.6;
  const stopAfterSeconds = 3.8; // just after the fade-out has ended

  const bongGain = ctx.createGain(); // shared volume control for all tones
  bongGain.gain.setValueAtTime(SILENT_VOLUME, startAt);
  bongGain.connect(master);

  pitchMultipliers.forEach((pitchMultiplier, index) => {
    const oscillator = ctx.createOscillator(); // generates the tone
    oscillator.type = 'sine';
    oscillator.frequency.value = baseFrequency * pitchMultiplier;

    // Fade in almost instantly, then slowly fade out
    const toneGain = ctx.createGain();
    const peakVolume = volume * toneVolumes[index];
    toneGain.gain.setValueAtTime(SILENT_VOLUME, startAt);
    toneGain.gain.exponentialRampToValueAtTime(peakVolume, startAt + fadeInSeconds);
    toneGain.gain.exponentialRampToValueAtTime(SILENT_VOLUME, startAt + fadeOutEndSeconds);

    oscillator.connect(toneGain).connect(bongGain);
    oscillator.start(startAt);
    oscillator.stop(startAt + stopAfterSeconds);
  });

  bongGain.gain.setValueAtTime(1, startAt);
}

/**
 * Starts the looping rain sound and schedules its fade-in and fade-out.
 *
 * @param {number} startAt - When to start the rain, in seconds on the audio clock.
 * @returns {void}
 */
function startRain(startAt){
  const noiseLoopSeconds = 6;
  const rainVolume = 0.9;

  rainSource = ctx.createBufferSource();
  rainSource.buffer = makeNoiseBuffer(noiseLoopSeconds);
  rainSource.loop = true;

  // Remove the low rumble
  highpassFilter = ctx.createBiquadFilter();
  highpassFilter.type = 'highpass';
  highpassFilter.frequency.value = 500;

  // Remove the sharp hiss
  lowpassFilter = ctx.createBiquadFilter();
  lowpassFilter.type = 'lowpass';
  lowpassFilter.frequency.value = 6500;

  rainGain = ctx.createGain(); // volume control for the rain
  rainGain.gain.setValueAtTime(SILENT_VOLUME, startAt);

  // Sound path: noise -> filters -> rain volume -> master volume
  rainSource.connect(highpassFilter).connect(lowpassFilter).connect(rainGain).connect(master);
  rainSource.start(startAt);

  // Fade in over FADE seconds
  rainGain.gain.linearRampToValueAtTime(SILENT_VOLUME, startAt);
  rainGain.gain.exponentialRampToValueAtTime(rainVolume, startAt + FADE);

  // Hold the volume, then fade out at the end
  const fadeOutStart = startAt + (TOTAL - FADE);
  const fadeOutEnd = startAt + TOTAL;
  rainGain.gain.setValueAtTime(rainVolume, fadeOutStart);
  rainGain.gain.exponentialRampToValueAtTime(SILENT_VOLUME, fadeOutEnd);
}

/**
 * Updates the clock, progress ring and text for the current moment.
 * Schedules itself again on every screen refresh until the session is over.
 *
 * @returns {void}
 */
function tick(){
  const elapsedSeconds = ctx.currentTime - startTime;
  const remainingSeconds = TOTAL - elapsedSeconds;

  if(remainingSeconds <= 0){
    timeEl.textContent = '0:00';
    ring.setAttribute('stroke-dashoffset', '0');
    finish();
    return;
  }

  timeEl.textContent = formatSecondsToClock(remainingSeconds);

  const progress = elapsedSeconds / TOTAL; // 0 = just started, 1 = done
  const ringOffset = CIRC * (1 - progress); // the part of the ring that is still empty
  ring.setAttribute('stroke-dashoffset', ringOffset.toFixed(1));

  if(elapsedSeconds < FADE){
    subEl.textContent = 'settling in';
  } else if(remainingSeconds < FADE){
    subEl.textContent = 'letting go';
  } else {
    subEl.textContent = 'breathe';
  }

  rafId = requestAnimationFrame(tick);
}

/**
 * Ends a session that ran to completion: shows "session complete",
 * then resets the display after a short pause.
 *
 * @returns {void}
 */
function finish(){
  const resetDelayInMs = 2600;

  running = false;
  icon.innerHTML = iconPlay;
  playBtn.setAttribute('aria-label', 'Start meditation');
  subEl.textContent = 'session complete';

  if(rafId) cancelAnimationFrame(rafId);

  setTimeout(() => {
    timeEl.textContent = '5:00';
    ring.setAttribute('stroke-dashoffset', CIRC.toFixed(1));
    subEl.textContent = 'press play';
  }, resetDelayInMs);
}

/**
 * Ends a session early: cancels the timers, quickly fades out the rain
 * and resets the display.
 *
 * @returns {void}
 */
function stop(){
  const fadeOutSeconds = 0.6;
  const stopAfterSeconds = 0.7; // just after the fade-out has ended

  running = false;
  if(rafId) cancelAnimationFrame(rafId);
  if(endTimer) clearTimeout(endTimer);

  const now = ctx ? ctx.currentTime : 0;
  if(rainGain){
    // Drop the planned fades and fade out from the current volume instead
    rainGain.gain.cancelScheduledValues(now);
    rainGain.gain.setValueAtTime(rainGain.gain.value, now);
    rainGain.gain.exponentialRampToValueAtTime(SILENT_VOLUME, now + fadeOutSeconds);
  }
  if(rainSource){
    try {
      rainSource.stop(now + stopAfterSeconds);
    } catch(error){
      // Ignore errors from stopping the rain
    }
  }

  icon.innerHTML = iconPlay;
  playBtn.setAttribute('aria-label', 'Start meditation');
  timeEl.textContent = '5:00';
  ring.setAttribute('stroke-dashoffset', CIRC.toFixed(1));
  subEl.textContent = 'press play';
}

/**
 * Starts a session: sets up the audio if needed, plays the opening bong,
 * starts the rain, schedules the closing bong and starts updating the display.
 *
 * @returns {Promise<void>} Resolves once the session has started.
 */
async function start(){
  const masterVolume = 0.85;
  const bongVolume = 0.55;
  const startDelaySeconds = 0.05; // gives the browser a moment to prepare the sound
  const rainDelaySeconds = 0.5; // the rain starts just after the bong
  const closingBongDelayInMs = (TOTAL - 0.1) * 1000; // just before the session ends

  // Create the audio context once, on the first click
  if(!ctx){
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = masterVolume;
    master.connect(ctx.destination);
  }
  if(ctx.state === 'suspended') await ctx.resume();

  running = true;
  icon.innerHTML = iconPause;
  playBtn.setAttribute('aria-label', 'Stop meditation');
  subEl.textContent = 'beginning';

  startTime = ctx.currentTime + startDelaySeconds;
  playBong(startTime, bongVolume);
  startRain(startTime + rainDelaySeconds);

  endTimer = setTimeout(() => {
    if(running) playBong(ctx.currentTime, bongVolume);
  }, closingBongDelayInMs);
  rafId = requestAnimationFrame(tick);
}

ring.setAttribute('stroke-dasharray', CIRC.toFixed(1));
ring.setAttribute('stroke-dashoffset', CIRC.toFixed(1));

playBtn.addEventListener('click', () => {
  if(running) stop(); else start();
});
