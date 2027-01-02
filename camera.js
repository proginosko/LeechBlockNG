/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

var gCameraBlockedURL = null;
var gCameraBlockedSet = null;
var gCameraStream = null;
var gCameraRemainingSecs = null;
var gCameraInterval = null;
var gCameraAutoLoad = true;
var gCameraRequesting = false;
var gCameraCompleted = false;
var gCameraUnloading = false;

function formatRemaining(secs) {
	if (secs >= 60) {
		let m = Math.floor(secs / 60);
		let s = secs % 60;
		return `${m}:${(s < 10) ? "0" + s : s}`;
	}
	return `${secs} second(s)`;
}

function setCameraStatus(message, showRetry) {
	let statusDiv = document.getElementById("lbCameraStatus");
	let statusText = document.getElementById("lbCameraStatusText");
	let retryBtn = document.getElementById("lbCameraRetryBtn");
	if (!statusDiv || !statusText || !retryBtn) return;

	if (message) {
		statusText.innerText = message;
		retryBtn.style.display = showRetry ? "" : "none";
		statusDiv.style.display = "flex";
	} else {
		statusText.innerText = "";
		retryBtn.style.display = "none";
		statusDiv.style.display = "none";
	}
}

function setPausedMessage(message) {
	let pausedEl = document.getElementById("lbCameraPausedText");
	if (!pausedEl) return;

	if (message) {
		pausedEl.innerText = message;
		pausedEl.style.display = "";
	} else {
		pausedEl.innerText = "";
		pausedEl.style.display = "none";
	}
}

function updateCountdownDisplay() {
	let secsEl = document.getElementById("lbCameraSeconds");
	if (secsEl && gCameraRemainingSecs !== null) {
		secsEl.innerText = formatRemaining(gCameraRemainingSecs);
	}
}

function hasLiveVideoTrack() {
	if (!gCameraStream) return false;
	return gCameraStream.getVideoTracks().some((track) => track.readyState === "live");
}

function pauseCountdown() {
	if (gCameraInterval !== null) {
		window.clearInterval(gCameraInterval);
		gCameraInterval = null;
	}
}

function resumeCountdown() {
	if (gCameraInterval !== null || gCameraCompleted || gCameraRemainingSecs === null || gCameraRemainingSecs <= 0) {
		return;
	}
	gCameraInterval = window.setInterval(onCameraTick, 1000);
}

function onCameraTick() {
	if (gCameraCompleted || gCameraUnloading) {
		pauseCountdown();
		return;
	}

	if (document.hidden) {
		stopCamera();
		setCameraStatus("Camera paused while this tab is hidden.", false);
		setPausedMessage("Timer paused — keep this page open to continue.");
		return;
	}

	if (!hasLiveVideoTrack()) {
		stopCamera();
		setCameraStatus("Camera stream ended. Click Retry to resume the timer.", true);
		setPausedMessage("Timer paused until the camera is active again.");
		return;
	}

	setPausedMessage("");
	gCameraRemainingSecs = Math.max(0, gCameraRemainingSecs - 1);
	updateCountdownDisplay();

	if (gCameraRemainingSecs === 0) {
		gCameraCompleted = true;
		stopCamera();

		let countdownText = document.getElementById("lbCameraCountdownText");
		if (countdownText) {
			countdownText.innerText = gCameraAutoLoad
					? "Time complete. Loading page..."
					: "Time complete. You may now open the blocked page above.";
		}

		browser.runtime.sendMessage({
			type: "camera",
			blockedURL: gCameraBlockedURL,
			blockedSet: gCameraBlockedSet
		});
	}
}

function stopCamera() {
	pauseCountdown();

	if (gCameraStream) {
		for (let track of gCameraStream.getTracks()) {
			track.stop();
		}
		gCameraStream = null;
	}

	let video = document.getElementById("lbCameraVideo");
	if (video) {
		video.srcObject = null;
	}
}

function describeCameraError(error) {
	let name = error && error.name;
	if (name === "NotAllowedError" || name === "PermissionDeniedError") {
		return "Camera permission was denied. Allow camera access (you can check \"Remember this decision\" in Firefox) to start.";
	}
	if (name === "NotFoundError" || name === "DevicesNotFoundError") {
		return "No camera was found on this device. Connect a camera and click Retry.";
	}
	if (name === "NotReadableError" || name === "TrackStartError") {
		return "Your camera is in use by another application or tab. Close it and click Retry.";
	}
	if (name === "OverconstrainedError") {
		return "Unable to access a suitable camera. Click Retry to try again.";
	}
	return "Unable to start camera: " + (error && error.message ? error.message : error);
}

async function startCamera() {
	if (gCameraStream || gCameraRequesting || gCameraCompleted || gCameraUnloading || document.hidden) {
		return;
	}

	if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
		setCameraStatus("Camera access is not supported in this browser context.", false);
		setPausedMessage("Timer paused — camera unavailable.");
		return;
	}

	gCameraRequesting = true;
	setCameraStatus("Requesting camera access...", false);

	try {
		let stream = await navigator.mediaDevices.getUserMedia({
			video: { facingMode: "user" },
			audio: false
		});

		// Release immediately if page closed/hid while awaiting permission
		if (gCameraCompleted || gCameraUnloading || document.hidden) {
			for (let track of stream.getTracks()) {
				track.stop();
			}
			return;
		}

		gCameraStream = stream;
		let video = document.getElementById("lbCameraVideo");
		if (video) {
			video.srcObject = stream;
		}

		for (let track of stream.getVideoTracks()) {
			track.addEventListener("ended", () => {
				if (!gCameraCompleted && !gCameraUnloading) {
					stopCamera();
					setCameraStatus("Camera disconnected. Click Retry to resume.", true);
					setPausedMessage("Timer paused until the camera is active again.");
				}
			});
		}

		setCameraStatus("", false);
		setPausedMessage("");
		resumeCountdown();
	} catch (error) {
		setCameraStatus(describeCameraError(error), true);
		if (gCameraRemainingSecs !== null) {
			setPausedMessage("Timer paused until the camera is active again.");
		}
	} finally {
		gCameraRequesting = false;
	}
}

function initCameraPage(info) {
	if (!info) return;

	gCameraBlockedURL = info.blockedURL;
	gCameraBlockedSet = info.blockedSet;
	gCameraAutoLoad = info.cameraAutoLoad !== false;

	// Custom prompt text (optional)
	let promptDiv = document.getElementById("lbCameraPromptDiv");
	let promptEl = document.getElementById("lbCameraPrompt");
	if (promptDiv && promptEl && info.cameraPrompt) {
		promptEl.innerText = info.cameraPrompt;
		promptDiv.style.display = "";
	}

	// Mirror option
	let video = document.getElementById("lbCameraVideo");
	if (video && info.cameraMirror !== false) {
		video.classList.add("mirrored");
	}

	// Countdown setup (only if cameraSecs is configured)
	let countdownText = document.getElementById("lbCameraCountdownText");
	let parsedSecs = parseInt(info.cameraSecs, 10);
	if (!isNaN(parsedSecs) && parsedSecs > 0) {
		gCameraRemainingSecs = parsedSecs;
		updateCountdownDisplay();
		if (countdownText) {
			countdownText.style.display = "";
		}
	} else {
		gCameraRemainingSecs = null;
		if (countdownText) {
			countdownText.style.display = "none";
		}
	}

	let retryBtn = document.getElementById("lbCameraRetryBtn");
	if (retryBtn) {
		retryBtn.addEventListener("click", startCamera);
	}

	if (document.hidden) {
		setCameraStatus("Camera paused while this tab is hidden.", false);
		if (gCameraRemainingSecs !== null) {
			setPausedMessage("Timer paused — keep this page open to continue.");
		}
	} else {
		startCamera();
	}
}

document.addEventListener("visibilitychange", () => {
	if (gCameraCompleted || gCameraUnloading) return;

	if (document.hidden) {
		stopCamera();
		setCameraStatus("Camera paused while this tab is hidden.", false);
		if (gCameraRemainingSecs !== null) {
			setPausedMessage("Timer paused — keep this page open to continue.");
		}
	} else {
		startCamera();
	}
});

window.addEventListener("pagehide", () => {
	gCameraUnloading = true;
	stopCamera();
});

window.addEventListener("beforeunload", () => {
	gCameraUnloading = true;
	stopCamera();
});

// Request block info from extension
browser.runtime.sendMessage({ type: "blocked" }).then(initCameraPage);
