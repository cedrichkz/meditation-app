// Session lengths must be multiples of RAIN_LOOP_SECONDS, so the rain repeats without a gap
const DEFAULT_SESSION_SECONDS = 300;
const SHORTEST_SESSION_SECONDS = 30;
const LONGEST_SESSION_SECONDS = 3600;
const SESSION_STEP_SECONDS = 60; // how much one arrow press or swipe step changes
const SWIPE_STEP_PIXELS = 40; // how far a finger moves for one step
const FADE = 5;   // seconds
const RECORDING_SAMPLE_RATE = 24000; // samples per second: enough for this rain, and keeps the file small
const RAIN_LOOP_SECONDS = 6; // the rain repeats after this many seconds
const RAIN_DELAY_SECONDS = 0.5; // the rain starts just after the opening bong
const CLOSING_BONG_SECONDS = 4; // extra time at the end, so the closing bong can fade out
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
const audioPlayer = document.getElementById('audioPlayer');
const CIRC = 2 * Math.PI * 112;
const SILENT_VOLUME = 0.0001; // practically silent; exponential fades cannot reach 0
const iconPause = '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
const iconPlay = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';

let running = false, rafId = null;
let recordingParts = null; // the opening, rain loop and ending that every session is built from
let recordingUrl = null; // the address of the current session's audio file, in memory
let fadeOutTimer = null;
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
 * @param {BaseAudioContext} audioContext - The audio context to create the buffer with.
 * @param {number} durationInSeconds - Length of the noise in seconds.
 * @returns {AudioBuffer} The buffer containing the generated noise.
 */
function makeNoiseBuffer(audioContext, durationInSeconds){
  const channelCount = 1;
  const smoothing = 0.02; // lower = deeper, softer noise
  const volumeBoost = 3.2; // smoothing makes the noise quieter, so turn it back up

  const sampleRate = 48000; // samples per second; a different number changes how the rain sounds
  const sampleCount = sampleRate * durationInSeconds;
  const noiseBuffer = audioContext.createBuffer(channelCount, sampleCount, sampleRate);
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
 * Adds a bell-like "bong" to the sound, made of four tones that fade out together.
 *
 * @param {BaseAudioContext} audioContext - The audio context to create the sound with.
 * @param {AudioNode} output - Where to send the sound.
 * @param {number} startAt - When to play the bong, in seconds from the beginning.
 * @param {number} volume - Peak volume of the loudest tone (0 to 1).
 * @returns {void}
 */
function playBong(audioContext, output, startAt, volume){
  const baseFrequency = 220; // pitch of the lowest tone, in Hz
  const pitchMultipliers = [1, 2.01, 3.2, 4.8]; // pitch of each tone, relative to the base
  const toneVolumes = [1, 0.5, 0.28, 0.14]; // higher tones are quieter
  const fadeInSeconds = 0.02;
  const fadeOutEndSeconds = 3.6;
  const stopAfterSeconds = 3.8; // just after the fade-out has ended

  const bongGain = audioContext.createGain(); // shared volume control for all tones
  bongGain.gain.setValueAtTime(SILENT_VOLUME, startAt);
  bongGain.connect(output);

  pitchMultipliers.forEach((pitchMultiplier, index) => {
    const oscillator = audioContext.createOscillator(); // generates the tone
    oscillator.type = 'sine';
    oscillator.frequency.value = baseFrequency * pitchMultiplier;

    // Fade in almost instantly, then slowly fade out
    const toneGain = audioContext.createGain();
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
 * Adds the looping rain to the sound, including its fade-in and fade-out.
 *
 * @param {BaseAudioContext} audioContext - The audio context to create the sound with.
 * @param {AudioNode} output - Where to send the sound.
 * @param {number} startAt - When to start the rain, in seconds from the beginning.
 * @param {number} durationInSeconds - How long the rain lasts.
 * @returns {void}
 */
function startRain(audioContext, output, startAt, durationInSeconds){
  const rainVolume = 0.9;

  const rainSource = audioContext.createBufferSource();
  rainSource.buffer = makeNoiseBuffer(audioContext, RAIN_LOOP_SECONDS);
  rainSource.loop = true;

  // Remove the low rumble
  const highpassFilter = audioContext.createBiquadFilter();
  highpassFilter.type = 'highpass';
  highpassFilter.frequency.value = 500;

  // Remove the sharp hiss
  const lowpassFilter = audioContext.createBiquadFilter();
  lowpassFilter.type = 'lowpass';
  lowpassFilter.frequency.value = 6500;

  const rainGain = audioContext.createGain(); // volume control for the rain
  rainGain.gain.setValueAtTime(SILENT_VOLUME, startAt);

  // Sound path: noise -> filters -> rain volume -> output
  rainSource.connect(highpassFilter).connect(lowpassFilter).connect(rainGain).connect(output);
  rainSource.start(startAt);

  // Fade in over FADE seconds
  rainGain.gain.linearRampToValueAtTime(SILENT_VOLUME, startAt);
  rainGain.gain.exponentialRampToValueAtTime(rainVolume, startAt + FADE);

  // Hold the volume, then fade out at the end
  const fadeOutStart = startAt + (durationInSeconds - FADE);
  const fadeOutEnd = startAt + durationInSeconds;
  rainGain.gain.setValueAtTime(rainVolume, fadeOutStart);
  rainGain.gain.exponentialRampToValueAtTime(SILENT_VOLUME, fadeOutEnd);

  // The rain loops forever, so stop it once it has faded out
  rainSource.stop(fadeOutEnd);
}

/**
 * Converts recorded samples to the 16-bit numbers that a WAV file uses.
 *
 * @param {Float32Array} samples - The recorded samples, from -1 to 1.
 * @returns {Int16Array} The same samples, from -32767 to 32767.
 */
function convertToWavSamples(samples){
  const loudestWavValue = 32767;
  return Int16Array.from(samples, (sample) => {
    const limitedSample = Math.max(-1, Math.min(1, sample));
    return Math.round(limitedSample * loudestWavValue);
  });
}

/**
 * Creates the first 44 bytes of a WAV file, which tell the audio player how to read the rest.
 *
 * @param {number} audioByteCount - The size of the sound that follows, in bytes.
 * @returns {ArrayBuffer} The header.
 */
function createWavHeader(audioByteCount){
  const headerByteCount = 44;
  const channelCount = 1;
  const bytesPerSample = 2;
  const header = new DataView(new ArrayBuffer(headerByteCount));
  const writeText = (position, text) => {
    [...text].forEach((letter, index) => header.setUint8(position + index, letter.charCodeAt(0)));
  };

  writeText(0, 'RIFF');
  header.setUint32(4, headerByteCount - 8 + audioByteCount, true); // file size after this number
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  header.setUint32(16, 16, true); // size of the format description
  header.setUint16(20, 1, true); // 1 = uncompressed sound
  header.setUint16(22, channelCount, true);
  header.setUint32(24, RECORDING_SAMPLE_RATE, true);
  header.setUint32(28, RECORDING_SAMPLE_RATE * channelCount * bytesPerSample, true); // bytes per second
  header.setUint16(32, channelCount * bytesPerSample, true);
  header.setUint16(34, bytesPerSample * 8, true); // bits per sample
  writeText(36, 'data');
  header.setUint32(40, audioByteCount, true);
  return header.buffer;
}

/**
 * Records the shortest session and cuts it into an opening, a piece of rain
 * that can repeat without a gap, and an ending.
 *
 * @returns {Promise<void>} Resolves once recordingParts is ready.
 */
async function prepareRecording(){
  const masterVolume = 0.85;
  const bongVolume = 0.55;
  const closingBongAt = SHORTEST_SESSION_SECONDS - 0.1; // just before the session ends
  const recordingSeconds = SHORTEST_SESSION_SECONDS + CLOSING_BONG_SECONDS;

  // An offline audio context records the sound at full speed instead of playing it
  const sampleCount = recordingSeconds * RECORDING_SAMPLE_RATE;
  const audioContext = new OfflineAudioContext(1, sampleCount, RECORDING_SAMPLE_RATE);
  const masterGain = audioContext.createGain();
  masterGain.gain.value = masterVolume;
  masterGain.connect(audioContext.destination);

  playBong(audioContext, masterGain, 0, bongVolume);
  startRain(audioContext, masterGain, RAIN_DELAY_SECONDS, SHORTEST_SESSION_SECONDS);
  playBong(audioContext, masterGain, closingBongAt, bongVolume);

  const recording = await audioContext.startRendering();
  const wavSamples = convertToWavSamples(recording.getChannelData(0));

  // Cut the loop after the fade-in, once the rain has a steady volume
  const loopStartSeconds = RAIN_DELAY_SECONDS + FADE + 1;
  const loopStart = loopStartSeconds * RECORDING_SAMPLE_RATE;
  const loopEnd = loopStart + RAIN_LOOP_SECONDS * RECORDING_SAMPLE_RATE;
  recordingParts = {
    opening: new Blob([wavSamples.slice(0, loopEnd)]),
    rainLoop: new Blob([wavSamples.slice(loopStart, loopEnd)]),
    ending: new Blob([wavSamples.slice(loopEnd)])
  };
}

/**
 * Builds the audio file for a whole session by repeating the rain loop
 * between the opening and the ending.
 *
 * @param {number} durationInSeconds - The session length in seconds.
 * @returns {Blob} The WAV file.
 */
function buildSessionRecording(durationInSeconds){
  const { opening, rainLoop, ending } = recordingParts;
  const loopCount = Math.round((durationInSeconds - SHORTEST_SESSION_SECONDS) / RAIN_LOOP_SECONDS);
  const audioByteCount = opening.size + loopCount * rainLoop.size + ending.size;
  const repeatedRain = new Array(loopCount).fill(rainLoop);
  return new Blob([createWavHeader(audioByteCount), opening, ...repeatedRain, ending], { type: 'audio/wav' });
}

/**
 * Removes the current recording from the audio player and from memory.
 * This also removes it from the lock screen.
 *
 * @returns {void}
 */
function unloadRecording(){
  clearInterval(fadeOutTimer);
  audioPlayer.pause();
  audioPlayer.removeAttribute('src');
  audioPlayer.load();
  if(recordingUrl) URL.revokeObjectURL(recordingUrl);
  recordingUrl = null;
}

/**
 * Quickly fades out the recording and then unloads it.
 * iPhones do not let a website change the volume, so there it stops right away.
 *
 * @returns {void}
 */
function fadeOutRecording(){
  const volumeStep = 0.1;
  const stepDurationInMs = 60;

  clearInterval(fadeOutTimer);
  fadeOutTimer = setInterval(() => {
    const previousVolume = audioPlayer.volume;
    audioPlayer.volume = Math.max(0, previousVolume - volumeStep);
    const canChangeVolume = audioPlayer.volume !== previousVolume;
    if(!canChangeVolume || audioPlayer.volume === 0) unloadRecording();
  }, stepDurationInMs);
}

/**
 * Shows the name of the sound on the lock screen, on phones that support it.
 *
 * @returns {void}
 */
function showOnLockScreen(){
  if(!('mediaSession' in navigator) || !window.MediaMetadata) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: 'Rain',
    artist: formatSecondsToWords(sessionSeconds)
  });
}

/**
 * Changes the icon of the play button and its description for screen readers.
 *
 * @param {string} iconSvg - The icon to show: iconPlay or iconPause.
 * @param {string} description - What pressing the button does.
 * @returns {void}
 */
function updatePlayButton(iconSvg, description){
  icon.innerHTML = iconSvg;
  playBtn.setAttribute('aria-label', description);
}

/**
 * Updates the clock, progress ring and text for the current moment.
 * Schedules itself again on every screen refresh until the session is over.
 *
 * @returns {void}
 */
function tick(){
  const elapsedSeconds = audioPlayer.currentTime;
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

  if(audioPlayer.paused){
    subEl.textContent = 'paused';
  } else if(elapsedSeconds < FADE){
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
  updatePlayButton(iconPlay, 'Start meditation');
  subEl.textContent = 'session complete';

  if(rafId) cancelAnimationFrame(rafId);

  setTimeout(() => {
    showSessionLength();
    ring.setAttribute('stroke-dashoffset', CIRC.toFixed(1));
    subEl.textContent = 'press play';
  }, resetDelayInMs);
}

/**
 * Ends a session early: fades out the sound and resets the display.
 *
 * @returns {void}
 */
function stop(){
  running = false;
  updateDurationArrows();
  if(rafId) cancelAnimationFrame(rafId);
  fadeOutRecording();

  updatePlayButton(iconPlay, 'Start meditation');
  showSessionLength();
  ring.setAttribute('stroke-dashoffset', CIRC.toFixed(1));
  subEl.textContent = 'press play';
}

/**
 * Plays the recording, or continues it after a pause.
 * Ends the session if the browser refuses to play it.
 *
 * @returns {Promise<void>} Resolves once the sound plays or has failed.
 */
async function playRecording(){
  try {
    await audioPlayer.play();
  } catch(error){
    const wasInterrupted = error.name === 'AbortError'; // stopped or restarted before it could play
    if(wasInterrupted || !running) return;
    stop();
    subEl.textContent = 'could not play the sound, try again';
  }
}

/**
 * Starts a session: builds the recording for the chosen length, plays it
 * and starts updating the display.
 *
 * @returns {void}
 */
function start(){
  unloadRecording(); // the previous session may still be fading out
  recordingUrl = URL.createObjectURL(buildSessionRecording(sessionSeconds));
  audioPlayer.src = recordingUrl;
  audioPlayer.volume = 1;

  running = true;
  updateDurationArrows();
  updatePlayButton(iconPause, 'Stop meditation');
  subEl.textContent = 'beginning';

  playRecording();
  showOnLockScreen();
  rafId = requestAnimationFrame(tick);
}

/**
 * Prepares the sound when the page loads. The play button works once this is done.
 *
 * @returns {Promise<void>} Resolves once the sound is ready or has failed.
 */
async function prepareApp(){
  playBtn.disabled = true;
  try {
    await prepareRecording();
    playBtn.disabled = false;
  } catch(error){
    console.error(error);
    subEl.textContent = 'this browser cannot create the sound';
  }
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

// The recording can also be paused from outside the page, such as on the lock screen
audioPlayer.addEventListener('pause', () => {
  if(running && !audioPlayer.ended) updatePlayButton(iconPlay, 'Continue meditation');
});
audioPlayer.addEventListener('play', () => {
  if(running) updatePlayButton(iconPause, 'Stop meditation');
});
audioPlayer.addEventListener('ended', () => {
  if(running) finish(); // the screen was locked, so tick has not done this yet
  unloadRecording();
});

playBtn.addEventListener('click', () => {
  if(!running) start();
  else if(audioPlayer.paused) playRecording();
  else stop();
});

prepareApp();
