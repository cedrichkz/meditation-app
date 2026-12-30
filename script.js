const DEFAULT_SESSION_SECONDS = 300;
const SHORTEST_SESSION_SECONDS = 30;
const LONGEST_SESSION_SECONDS = 3600;
const SESSION_STEP_SECONDS = 60; // how much one arrow press or swipe step changes
const SWIPE_STEP_PIXELS = 40; // how far a finger moves for one step
const FADE = 5;   // seconds
const playBtn = document.getElementById('playBtn');
const icon = document.getElementById('icon');
const timeEl = document.getElementById('time');
const subEl = document.getElementById('sub');
const labelEl = document.getElementById('label');
const swipeArea = document.querySelector('.stage');
const durationPicker = document.getElementById('durationPicker'); // the clock with its two arrows
const increaseDurationBtn = document.getElementById('increaseDurationBtn');
const decreaseDurationBtn = document.getElementById('decreaseDurationBtn');
const ring = document.getElementById('ring');
const CIRC = 2 * Math.PI * 112;
const SILENT_VOLUME = 0.0001; // practically silent; exponential fades cannot reach 0
const iconPause = '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
const iconPlay = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';

let ctx, master, rainGain, rainSource, highpassFilter, lowpassFilter;
let running = false, startTime = 0, rafId = null, endTimer = null;
let sessionSeconds = DEFAULT_SESSION_SECONDS; // the length chosen with the arrows or a swipe
let lastSwipeStepY = null; // finger height at the last step, null when not swiping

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
 * Describes a duration in words, for the label above the play button.
 *
 * @param {number} durationInSeconds - Duration in seconds.
 * @returns {string} The description, e.g. 300 -> "5 minutes" or 20 -> "20 seconds".
 */
function formatSecondsToWords(durationInSeconds){
  const isUnderOneMinute = durationInSeconds < 60;
  const amount = isUnderOneMinute
    ? durationInSeconds
    : Number((durationInSeconds / 60).toFixed(1)); // at most one decimal, e.g. 1.5
  const unit = isUnderOneMinute ? 'second' : 'minute';
  return amount + ' ' + unit + (amount === 1 ? '' : 's');
}

/**
 * Shows the chosen session length in the clock and the label.
 *
 * @returns {void}
 */
function showSessionLength(){
  timeEl.textContent = formatSecondsToClock(sessionSeconds);
  labelEl.textContent = 'rain · ' + formatSecondsToWords(sessionSeconds);
}

/**
 * Hides the arrows during a session, and disables an arrow
 * when the shortest or longest session length is reached.
 *
 * @returns {void}
 */
function updateDurationArrows(){
  durationPicker.classList.toggle('arrows-hidden', running);
  decreaseDurationBtn.disabled = sessionSeconds <= SHORTEST_SESSION_SECONDS;
  increaseDurationBtn.disabled = sessionSeconds >= LONGEST_SESSION_SECONDS;
}

/**
 * Changes the session length and updates the display.
 * Does nothing during a session. The length always stays within the allowed range.
 *
 * @param {number} newSessionSeconds - The wanted session length in seconds.
 * @returns {void}
 */
function setSessionLength(newSessionSeconds){
  if(running) return;

  const atLeastShortest = Math.max(SHORTEST_SESSION_SECONDS, newSessionSeconds);
  sessionSeconds = Math.min(LONGEST_SESSION_SECONDS, atLeastShortest);
  showSessionLength();
  updateDurationArrows();
}

/**
 * Makes the session one step longer: 0:30 -> 1:00 -> 2:00 -> 3:00 and so on.
 *
 * @returns {void}
 */
function increaseSessionLength(){
  const isUnderOneStep = sessionSeconds < SESSION_STEP_SECONDS;
  // From 0:30, go to 1:00 instead of 1:30
  setSessionLength(isUnderOneStep ? SESSION_STEP_SECONDS : sessionSeconds + SESSION_STEP_SECONDS);
}

/**
 * Makes the session one step shorter: 3:00 -> 2:00 -> 1:00 -> 0:30.
 *
 * @returns {void}
 */
function decreaseSessionLength(){
  // From 1:00 this would be 0:00, which setSessionLength turns into the shortest length
  setSessionLength(sessionSeconds - SESSION_STEP_SECONDS);
}

/**
 * Remembers where a swipe starts. Ignores gestures with more than one finger.
 *
 * @param {TouchEvent} touchEvent - The event from the finger touching the screen.
 * @returns {void}
 */
function startSwipe(touchEvent){
  const isOneFinger = touchEvent.touches.length === 1;
  lastSwipeStepY = isOneFinger ? touchEvent.touches[0].clientY : null;
}

/**
 * Changes the session length while swiping: up is longer, down is shorter.
 * A longer swipe changes it by several steps.
 *
 * @param {TouchEvent} touchEvent - The event from the finger moving over the screen.
 * @returns {void}
 */
function moveSwipe(touchEvent){
  if(lastSwipeStepY === null) return;

  const fingerY = touchEvent.touches[0].clientY; // 0 is the top of the screen
  while(lastSwipeStepY - fingerY >= SWIPE_STEP_PIXELS){
    increaseSessionLength();
    lastSwipeStepY -= SWIPE_STEP_PIXELS;
  }
  while(fingerY - lastSwipeStepY >= SWIPE_STEP_PIXELS){
    decreaseSessionLength();
    lastSwipeStepY += SWIPE_STEP_PIXELS;
  }
}

/**
 * Ends the current swipe.
 *
 * @returns {void}
 */
function endSwipe(){
  lastSwipeStepY = null;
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
  const fadeOutStart = startAt + (sessionSeconds - FADE);
  const fadeOutEnd = startAt + sessionSeconds;
  rainGain.gain.setValueAtTime(rainVolume, fadeOutStart);
  rainGain.gain.exponentialRampToValueAtTime(SILENT_VOLUME, fadeOutEnd);

  // The rain loops forever, so stop it once it has faded out
  rainSource.stop(fadeOutEnd);
}

/**
 * Updates the clock, progress ring and text for the current moment.
 * Schedules itself again on every screen refresh until the session is over.
 *
 * @returns {void}
 */
function tick(){
  const elapsedSeconds = ctx.currentTime - startTime;
  const remainingSeconds = sessionSeconds - elapsedSeconds;

  if(remainingSeconds <= 0){
    timeEl.textContent = '0:00';
    ring.setAttribute('stroke-dashoffset', '0');
    finish();
    return;
  }

  timeEl.textContent = formatSecondsToClock(remainingSeconds);

  const progress = elapsedSeconds / sessionSeconds; // 0 = just started, 1 = done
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
  updateDurationArrows();
  icon.innerHTML = iconPlay;
  playBtn.setAttribute('aria-label', 'Start meditation');
  subEl.textContent = 'session complete';

  if(rafId) cancelAnimationFrame(rafId);

  setTimeout(() => {
    showSessionLength();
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
  updateDurationArrows();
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
  showSessionLength();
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

  // Create the audio context once, on the first click
  if(!ctx){
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = masterVolume;
    master.connect(ctx.destination);
  }
  if(ctx.state === 'suspended') await ctx.resume();

  running = true;
  updateDurationArrows();
  icon.innerHTML = iconPause;
  playBtn.setAttribute('aria-label', 'Stop meditation');
  subEl.textContent = 'beginning';

  startTime = ctx.currentTime + startDelaySeconds;
  playBong(startTime, bongVolume);
  startRain(startTime + rainDelaySeconds);

  const closingBongDelayInMs = (sessionSeconds - 0.1) * 1000; // just before the session ends
  endTimer = setTimeout(() => {
    if(running) playBong(ctx.currentTime, bongVolume);
  }, closingBongDelayInMs);
  rafId = requestAnimationFrame(tick);
}

showSessionLength();
updateDurationArrows();
ring.setAttribute('stroke-dasharray', CIRC.toFixed(1));
ring.setAttribute('stroke-dashoffset', CIRC.toFixed(1));

increaseDurationBtn.addEventListener('click', increaseSessionLength);
decreaseDurationBtn.addEventListener('click', decreaseSessionLength);

swipeArea.addEventListener('touchstart', startSwipe, { passive: true });
swipeArea.addEventListener('touchmove', moveSwipe, { passive: true });
swipeArea.addEventListener('touchend', endSwipe);
swipeArea.addEventListener('touchcancel', endSwipe);

playBtn.addEventListener('click', () => {
  if(running) stop(); else start();
});
