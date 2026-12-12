import {encode, decode} from "@SignalRGB/base64";

export function Name() { return "Twinkly"; }
export function Version() { return "1.0.1"; }
export function Type() { return "network"; }
export function Publisher() { return "WhirlwindFX"; }
export function Size() { return [1, 1]; }
export function DefaultComponentBrand() { return "Twinkly";}
/* global
discovery:readonly
controller:readonly
shutdownColor:readonly
LightingMode:readonly
forcedColor:readonly
turnOffOnShutdown:readonly
autoReconnect:readonly
manualLEDMode:readonly
xScale:readonly
yScale:readonly
maxNetworkFPS:readonly
skipDuplicateFrames:readonly
*/
export function ControllableParameters() {
	return [
		{property:"shutdownColor", group:"lighting", label:"Shutdown Color", description: "This color is applied to the device when the System, or SignalRGB is shutting down", min:"0", max:"360", type:"color", default:"#000000"},
		{property:"LightingMode", group:"lighting", label:"Lighting Mode", description: "Determines where the device's RGB comes from. Canvas will pull from the active Effect, while Forced will override it to a specific color", type:"combobox", values:["Canvas", "Forced"], default:"Canvas"},
		{property:"forcedColor", group:"lighting", label:"Forced Color", description: "The color used when 'Forced' Lighting Mode is enabled", min:"0", max:"360", type:"color", default:"#009bde"},
		{property:"turnOffOnShutdown", group:"settings", label:"Turn off on unlink process", description: "This turns off the device during the unlink/disabling of the device process or shutdown of the app", type:"boolean", default:"false"},
		{property:"autoReconnect", group:"", label:"Auto Reconnect", description: "Auto Reconnect when connection is lost", type:"boolean", default: false},
		{property:"maxNetworkFPS", group:"settings", label:"Max Network FPS", description:"Maximum complete color frames sent per second", step:"1", type:"number", min:"1", max:"60", default:"15"},
		{property:"skipDuplicateFrames", group:"settings", label:"Skip Duplicate Frames", description:"Skip unchanged color frames; resend a complete frame every second to maintain realtime mode", type:"boolean", default:true},
		{property:"manualLEDMode", group:"", label:"Manual LED Mode", description: "Enables manual LED mode, when disabled, LEDs are fetched from the device", type:"boolean", default: false},
	];
}

export function Initialize() {
	resetNetworkFrameState();
	device.addFeature("udp");
	device.addFeature("base64");
	Twinkly.fetchFirmwareVersionFromDevice();
	Twinkly.deviceLogin();
	Twinkly.verifyToken(Twinkly.getAuthenticationToken(), Twinkly.getChallengeResponse());
	Twinkly.fetchDeviceInformation();
	Twinkly.fetchDeviceBrightness();
	Twinkly.setDeviceBrightness("enabled", "A", 100);
	Twinkly.setLEDMode("rt");
	Twinkly.decodeAuthToken();
	Twinkly.fetchDeviceLayoutType();
	device.log("Device Initialized.");
}

// Per-device frame limiter. Keep HTTP connection checks independent of frame timing.
let lastFrameSampleAt = null;
let lastSentFrame = null;
let lastSentFrameAt = null;
const NETWORK_REFRESH_MS = 1000;

function resetNetworkFrameState() {
	lastFrameSampleAt = null;
	lastSentFrame = null;
	lastSentFrameAt = null;
}

function framesEqual(a, b) {
	if(a === null || a.length !== b.length) return false;
	for(let i = 0; i < b.length; i++) {
		if(a[i] !== b[i]) return false;
	}
	return true;
}

export function Render() {
	checkConnectionStatus();

	const now = Date.now();
	const requestedFPS = typeof maxNetworkFPS === "undefined" ? 15 : Number(maxNetworkFPS);
	const fps = Number.isFinite(requestedFPS) ? Math.max(1, Math.min(60, requestedFPS)) : 15;

	if(lastFrameSampleAt !== null && now >= lastFrameSampleAt &&
		now - lastFrameSampleAt < 1000 / fps) {
		return;
	}
	lastFrameSampleAt = now;
	sendColors();
}

export function Shutdown(SystemSuspending) {
	const color = SystemSuspending ? "#000000" : shutdownColor;
	sendColors(color);

	if(turnOffOnShutdown){
		Twinkly.setLEDMode("off");
	}
}

export function onmanualLEDModeChanged() {
	resetNetworkFrameState();
	Twinkly.fetchDeviceLayoutType();
}

export function onxScaleChanged() {
	resetNetworkFrameState();
	Twinkly.fetchDeviceLayoutType();
}

export function onyScaleChanged() {
	resetNetworkFrameState();
	Twinkly.fetchDeviceLayoutType();
}

let savedConnectionCheckTimer = Date.now();
const connectionCheckTimeout = 60000;

function checkConnectionStatus() {
	if(Date.now() - savedConnectionCheckTimer < connectionCheckTimeout) {
		return;
	}
	const validToken = Twinkly.fetchLEDMode(true);

	if(validToken !== "Ok") {
		device.log(`Token: ${Twinkly.getAuthenticationToken()} invalidated.`);

		if(autoReconnect) {
			device.log("Attempting to fetch new authentication token and steal control back.");
			Twinkly.deviceLogin();
			Twinkly.verifyToken(Twinkly.getAuthenticationToken(), Twinkly.getChallengeResponse());
			Twinkly.setLEDMode("rt");
			Twinkly.decodeAuthToken();
			Twinkly.fetchDeviceLayoutType();
			resetNetworkFrameState();
		}
	}

	savedConnectionCheckTimer = Date.now();
}

function sendColors(overrideColor) {
	const RGBData = grabColors(overrideColor);
	const now = Date.now();
	const deduplicate = typeof skipDuplicateFrames === "undefined" ||
		(skipDuplicateFrames !== false && skipDuplicateFrames !== "false" && skipDuplicateFrames !== 0);

	// Only suppress complete frames, never individual UDP fragments.
	// Explicit shutdown colors bypass deduplication and frame timing.
	if(overrideColor === undefined && deduplicate &&
		lastSentFrameAt !== null && now >= lastSentFrameAt &&
		now - lastSentFrameAt < NETWORK_REFRESH_MS &&
		framesEqual(lastSentFrame, RGBData)) {
		return;
	}

	// Preserve upstream packet size, order and numbering. Do not mutate channel data.
	let packetIDX = 0;
	for(let offset = 0; offset < RGBData.length; offset += 900) {
		Twinkly.sendGen3RTFrame(packetIDX++, RGBData.slice(offset, offset + 900));
	}
	if(RGBData.length === 0) {
		Twinkly.sendGen3RTFrame(0, []);
	}

	lastSentFrame = RGBData.slice();
	lastSentFrameAt = now;
}

function grabColors(overrideColor) {
	let RGBData = [];
	const vLedPositions = Twinkly.getvLedPositions();
	const bytesPerLED = Twinkly.getNumberOfBytesPerLED();

	// Handles Manual LED Mode
	if(manualLEDMode){
		const ChannelLedCount = device.channel(`Channel 1`).LedCount();
		const componentChannel = device.channel(`Channel 1`);

		let channelData = [];
		if(overrideColor) {
			channelData = device.createColorArray(overrideColor, ChannelLedCount, "Inline");
		}else if(LightingMode === "Forced"){
			channelData = device.createColorArray(forcedColor, ChannelLedCount, "Inline");
		}else if(componentChannel.shouldPulseColors()){
			const pulseColor = device.getChannelPulseColor(`Channel 1`);
			const pulseCount = device.channel(`Channel 1`).LedLimit();
			channelData = device.createColorArray(pulseColor, pulseCount, "Inline");
		}else{
			channelData = device.channel(`Channel 1`).getColors("Inline");
		}

		// Handle different bytes per LED
		if(bytesPerLED === 4) {
			// Convert 3-byte RGB to 4-byte format with padding
			for(let i = 0; i < ChannelLedCount; i++) {
				const rgbIdx = i * 3;
				RGBData.push(0x00);
				RGBData.push(channelData[rgbIdx]);
				RGBData.push(channelData[rgbIdx + 1]);
				RGBData.push(channelData[rgbIdx + 2]);
			}
		} else {
			// Standard 3-byte RGB
			RGBData = channelData;
		}

		return RGBData;
	}

	// Handles Auto LED mode
	for(let iIdx = 0; iIdx < vLedPositions.length; iIdx++) {
		let col;
		const iPxX = vLedPositions[iIdx][0];
		const iPxY = vLedPositions[iIdx][1];

		if(overrideColor) {
			col = hexToRgb(overrideColor);
		} else if (LightingMode === "Forced") {
			col = hexToRgb(forcedColor);
		} else {
			col = device.color(iPxX, iPxY);
		}

		if(bytesPerLED === 4) {
			const iLedIdx = iIdx * 4;
			RGBData[iLedIdx] = 0x00;
			RGBData[iLedIdx+1] = col[0];
			RGBData[iLedIdx+2] = col[1];
			RGBData[iLedIdx+3] = col[2];
		} else {
			const iLedIdx = iIdx * 3;
			RGBData[iLedIdx] = col[0];
			RGBData[iLedIdx+1] = col[1];
			RGBData[iLedIdx+2] = col[2];
		}

	}

	return RGBData;
}

function hexToRgb(hex) {
	const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
	const colors = [];
	colors[0] = parseInt(result[1], 16);
	colors[1] = parseInt(result[2], 16);
	colors[2] = parseInt(result[3], 16);

	return colors;
}

// -------------------------------------------<( Discovery Service )>--------------------------------------------------

export function DiscoveryService() {
	this.IconUrl = "https://assets.signalrgb.com/brands/twinkly/logo.jpg";

	this.firstRun = true;

	this.Initialize = function(){
		service.log("Initializing Plugin!");
		service.log("Searching for network devices...");
	};

	this.UdpBroadcastPort = 5555;
	this.UdpListenPort = 59136;

	this.lastPollTime = 0;
	this.PollInterval = 60000;

	this.cache = new IPCache();

	this.activeDevices = [];

	this.LoadCachedDevices = function(){
		service.log("Loading Cached Devices...");

		for(const [key, value] of this.cache.Entries()){
			service.log(`Found Cached Device: [${key}: ${JSON.stringify(value)}]`);
			
			this.CreateControllerDevice(value);

			if(value.paired === true){ 
				this.link(value)
			}
		}

	};

	this.CheckForDevices = function(){
		if(Date.now() - discovery.lastPollTime < discovery.PollInterval){
			return;
		}

		discovery.lastPollTime = Date.now();
		service.log("Broadcasting device scan...");
		service.broadcast(`\x01discover`);
	};

	this.forceDiscovery = function(value) {

		let value_obj = {
			ip: value
		};

		console.log(`Testing manual discovery for ${value_obj.ip}...`)
		this.confirmTwinklyDevice(value_obj);
	};

	this.Update = function(){
		
		if(this.firstRun){
			this.LoadCachedDevices();
			this.firstRun = false;
		}

		for(const cont of service.controllers){
			cont.obj.update();
		}

		this.CheckForDevices();
	};

	this.Discovered = function(value) {
		// Debug
		//service.log(`Response: ` + JSON.stringify(value));

		// NOTE: The MAC in the UDP response (value.id) differs from the MAC returned by the HTTP gestalt API
		// (last octet is off by 1), so we cannot use value.id to check the cache here. Check by IP instead.
		const alreadyCached = [...this.cache.Entries()].some(([, cached]) => cached.ip === value.ip);
		if (!alreadyCached) {
			if(value.response.toString().includes("OKTwinkly") || value.response.toString().includes("WHEREAREYOU")) {
				service.log(`Possible Twinkly Lights found at ${value.ip}!`);
				this.confirmTwinklyDevice(value);
			} else {
				service.log(`Got bad response from ${value.ip}. Device most likely is not a set of Twinkly Lights`);
			}
		}
	};

	this.CreateControllerDevice = function(value){
		if(this.cache.Has(value.id)){
			service.log("Device found in cache, updating controller!")
			const cachedController = this.cache.Get(value.id)
			const controller = service.getController(cachedController.id);
			
			if(controller === undefined){
				service.log("Device controller not found, creating controller!")
				service.addController(new TwinklyController(value));
			}else{
				controller.updateWithValue(value);
			}
		} else {
			service.log("Device not found in cache, creating controller!")
			service.addController(new TwinklyController(value));
		}
	};

	this.confirmTwinklyDevice = function(value) {
		const challengeInput = encode(Array.from({length: 32}, () => Math.floor(Math.random() * 32)));
		let bytesPerLED = 0;
		XmlHttp.Post(`http://${value.ip}/xled/v1/login`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceLoginPacket = JSON.parse(xhr.response);
				service.log(`Authentication Token: ${deviceLoginPacket.authentication_token}`);
				service.log(`Challenge Response: ${deviceLoginPacket["challenge-response"]}`);
				service.log(`Login Return Code: ${deviceLoginPacket.code}`);
				value.name = "Twinkly";

				if(deviceLoginPacket["challenge-response"].length === 40) {

					XmlHttp.Get(`http://${value.ip}/xled/v1/gestalt`, (xhr) => {
						if(xhr.readyState === 4 && xhr.status === 200) {
							const deviceInformationPacket = JSON.parse(xhr.response);

							if(JSON.parse(xhr.response).code === 1000) {
								service.log(`Device Name: ${deviceInformationPacket.device_name}`);
								service.log(`Device Mac Address: ${deviceInformationPacket.mac}`);
								bytesPerLED = deviceInformationPacket.bytes_per_led;
								service.log(`Number of Bytes Per LED: ${bytesPerLED}`);

								const deviceType = Twinkly.deviceSKULibrary[deviceInformationPacket.product_code];
								value.deviceImage = Twinkly.deviceImageLibrary[deviceType];

								value.id = deviceInformationPacket.mac;
								value.name = deviceInformationPacket.device_name; //this is pretty slick. We grab the name in case a user decides that they want to change it, and if somehow two different ones flip ip's we're chilling.
								value.model = deviceInformationPacket.product_code;
							}
						}
					}, false);

					if(bytesPerLED > 2) {
						service.log("Device has 3 or more Bytes Per LED. Checking Controller.");

						// Check if the device is already in the cache before doing any work
						if(!this.cache.Has(value.id)) {
							if(!this.activeDevices.includes(value.id)) {
								this.activeDevices.push(value.id);
								this.CreateControllerDevice(value);
							} else {
								service.log("Device Already Active! Ignoring.");
							}
						} else {
							service.log(`Device Already in cache! Updating Twinkly device found at ${value.ip}.`);

							const cachedController = this.cache.Get(value.id);
							const controller = service.getController(cachedController.id);
							if(controller) {
								controller.updateWithValue(value);
							}

						}
					}
				}
			}
		}, {"challenge" : challengeInput}, true);
	};

	this.remove = function(controllerObj = false){

		if (controllerObj) {
			service.log(`Stopping control for ${controllerObj.ip}/${controllerObj.id}`);
			this.activeDevices = this.activeDevices.filter(id => id !== controllerObj.id);

			service.log(`Removing from cache: ${controllerObj.ip}/${controllerObj.id}`);
			this.cache.Remove(controllerObj.id)
			
			service.log(`Removing controller: ${controllerObj.ip}/${controllerObj.id}`);
			service.suppressController(controllerObj);
			service.removeController(controllerObj);
		} else {
			this.cache.PurgeCache();
			const cachedDevices = this.cache.Entries()
			service.log(cachedDevices);
	
			for(const [key, value] of cachedDevices){
				service.log(`Removing Cached Device: [${key}: ${JSON.stringify(value)}]`);
				service.suppressController(value);
				service.removeController(value);
			}

			this.cache.DumpCache();
		}

	};

	this.link = function(controllerObj){
		service.log(`Linking controller: ${controllerObj.ip}/${controllerObj.id} - Paired: ${controllerObj.paired ?? "false"} `);

		const cachedController = this.cache.Get(controllerObj.id)
		const controller = service.getController(cachedController.id);

		controller.paired = true;

		// Update controller
		controller.updateWithValue(controller);
		service.announceController(controller);

		// Update cache
		this.cacheControllerInfo(controller);

		service.log(`Linked controller: ${controllerObj.ip}/${controllerObj.id} - Paired: ${controller.paired} `);
	}

	this.unlink = function(controllerObj) {
		service.log(`Unlinking controller: ${JSON.stringify(controllerObj)}`);

		const cachedController = this.cache.Get(controllerObj.id)
		const controller = service.getController(cachedController.id);

		controller.paired = false;

		controller.updateWithValue(controller);
		service.suppressController(controller);

		// Update cache
		this.cacheControllerInfo(controller);
	}

	this.cacheControllerInfo = function(value) {
		discovery.cache.Add(
			value.id, {
				name: value.name,
				port: value.port,
				ip: value.ip,
				id: value.id,
				deviceImage: value.deviceImage,
				model: value.model,
				paired: value.paired,
				initialized: value.initialized
			}
		);
	}

	this.purgeIPCache = function() {
		this.cache.PurgeCache();
	};
}

class XmlHttp{
	static Get(url, callback, async = false){
		const xhr = new XMLHttpRequest();
		xhr.open("GET", url, async);

		xhr.setRequestHeader("Accept", "application/json");
		xhr.setRequestHeader("Content-Type", "application/json");

		xhr.onreadystatechange = callback.bind(null, xhr);

		xhr.send();
	}

	static GetWithAuth(url, callback, authToken = Twinkly.getAuthenticationToken(), async = false){
		const xhr = new XMLHttpRequest();
		xhr.open("GET", url, async);

		xhr.setRequestHeader("Accept", "application/json");
		xhr.setRequestHeader("Content-Type", "application/json");
		xhr.setRequestHeader('X-Auth-Token', authToken);

		xhr.onreadystatechange = callback.bind(null, xhr);

		xhr.send();
	}

	static Post(url, callback, data, async = false){
		const xhr = new XMLHttpRequest();
		xhr.open("POST", url, async);

		xhr.setRequestHeader("Accept", "application/json");
		xhr.setRequestHeader("Content-Type", "application/json");

		xhr.onreadystatechange = callback.bind(null, xhr);

		xhr.send(JSON.stringify(data));
	}

	static PostWithAuth(url, callback, data, authToken = Twinkly.getAuthenticationToken(), async = false){
		const xhr = new XMLHttpRequest();
		xhr.open("POST", url, async);

		xhr.setRequestHeader("Accept", "application/json");
		xhr.setRequestHeader('X-Auth-Token', authToken);
		xhr.setRequestHeader("Content-Type", "application/json");

		xhr.onreadystatechange = callback.bind(null, xhr);

		xhr.send(JSON.stringify(data));
	}

	static Put(url, callback, data, async = false){
		const xhr = new XMLHttpRequest();
		xhr.open("PUT", url, async);

		xhr.setRequestHeader("Accept", "application/json");
		xhr.setRequestHeader("Content-Type", "application/json");

		xhr.onreadystatechange = callback.bind(null, xhr);

		xhr.send(JSON.stringify(data));
	}
}
class TwinklyProtocol {
	constructor() {
		this.authentication_token = "";
		this.challenge_response = "";

		this.statusCodes = {
			1000 : "Ok",
			1001 : "Error",
			1101 : "Invalid Argument",
			1102 : "Error",
			1103 : "Error, Value too long or missing required object key?",
			1104 : "Error, Malformed Json?",
			1105 : "Invalid Argument Key",
			1107 : "Ok?",
			1108 : "Ok?",
			1205 : "Error With Firmware Upgrade"
		};

		this.config = {
			firmwareVersion : "",
			hardwareRevision: "",
			previousDeviceBrightness : -1,
			numberOfDeviceLEDs : -1,
			bytesPerLED : -1,
			decodedAuthToken : [],
			vLedNames : [],
			vLedPositions : []
		};

		this.layoutScale = {
			"25x25" : 12.5,
			"50x50" : 25,
			"100x100" : 50
		};

		this.deviceSKULibrary = {
			"TWC400STP" : "Clusters",
			"TWW210SPP" : "Curtain",
			"TWD200STPS" : "Dots",
			"TWD400STP" : "Dots",
			"TWF020STP" : "Festoon",
			"TWFL200STW" : "Flex",
			"TWI190SPP" : "Icicle",
			"TWWT050SPP" : "Light Tree", //2D
			"TWP300SPP" : "Light Tree",
			"TWL100ADP" : "Line",
			"TWG050SPP" : "Garland",
			"TG70P3D93P08" : "Prelit Tree",
			"TWT400SPP" : "Prelit Tree",
			"TWT250STP" : "Prelit Tree",
			"TG70P3G21P02" : "Prelit Tree",
			"TWR050SPP" : "Prelit Wreath",
			"TWB200STP" : "Spritzer",
			"TWQ064STW" : "Squares",
			"TWS100SPP" : "Strings",
			"TWS250STP" : "Strings",
			"TWS600STP" : "Strings"
		};

		this.deviceImageLibrary = {
			"Clusters" : "https://assets.signalrgb.com/devices/brands/twinkly/clusters.png",
			"Curtain" : "https://assets.signalrgb.com/devices/brands/twinkly/curtain.png",
			"Dots" : "https://assets.signalrgb.com/devices/brands/twinkly/dots.png",
			"Festoon" : "https://assets.signalrgb.com/devices/brands/twinkly/festoon.png",
			"Flex" : "https://assets.signalrgb.com/devices/brands/twinkly/flex.png",
			"Icicle" : "https://assets.signalrgb.com/devices/brands/twinkly/icicle.png",
			"Light Tree" : "https://assets.signalrgb.com/devices/brands/twinkly/light-tree.png",
			"Line" : "https://assets.signalrgb.com/devices/brands/twinkly/lines.png",
			"Garland" : "https://assets.signalrgb.com/devices/brands/twinkly/garland.png",
			"Prelit Tree" : "https://assets.signalrgb.com/devices/brands/twinkly/prelit-tree.png",
			"Prelit Wreath" : "https://assets.signalrgb.com/devices/brands/twinkly/wreath.png",
			"Spritzer" : "https://assets.signalrgb.com/devices/brands/twinkly/spritzer.png",
			"Squares" : "https://assets.signalrgb.com/devices/brands/twinkly/squares.png",
			"Strings" : "https://assets.signalrgb.com/devices/brands/twinkly/strings.png"
		};
	}

	getvLedNames() { return this.config.vLedNames; }
	setvLedNames(vLedNames) { this.config.vLedNames = vLedNames; }

	getvLedPositions() { return this.config.vLedPositions; }
	setvLedPositions(vLedPositions) { this.config.vLedPositions = vLedPositions; }

	getFirmwareVersion() { return this.config.firmwareVersion; }
	setFirmwareVersion(firmwareVersion) { this.config.firmwareVersion = firmwareVersion; }

	getHardwareRevision() { return this.config.hardwareRevision; }
	setHardwareRevision(hardwareRevision) { this.config.hardwareRevision = hardwareRevision; }

	getPrevousDeviceBrightness() { return this.config.previousDeviceBrightness; }
	setPreviousDeviceBrightness(previousDeviceBrightness) { this.config.previousDeviceBrightness = previousDeviceBrightness; }

	getAuthenticationToken() { return this.authentication_token; }
	setAuthenticationToken(authenticationToken) {this.authentication_token = authenticationToken; }

	getDecodedAuthenticationToken() { return this.config.decodedAuthToken; }
	setDecodedAuthenticationToken(decodedAuthToken) {this.config.decodedAuthToken = decodedAuthToken; }

	getChallengeResponse() { return this.challenge_response; }
	setChallengeResponse(challenge_response) {this.challenge_response = challenge_response; }

	getNumberOfLEDs() { return this.config.numberOfDeviceLEDs; }
	setNumberOfLEDs(numberOfDeviceLEDs) { this.config.numberOfDeviceLEDs = numberOfDeviceLEDs; }

	getNumberOfBytesPerLED() { return this.config.bytesPerLED; }
	setNumberOfBytesPerLED(bytesPerLED) { this.config.bytesPerLED = bytesPerLED; }

	setImageFromSKU(SKU) {
		const deviceType = this.deviceSKULibrary[SKU];
		device.setImageFromUrl(this.deviceImageLibrary[deviceType]);
	}

	decodeAuthToken() {
		const token = this.getAuthenticationToken();
		const decodedToken = base64.Decode(token);
		device.log("Decoded Auth Token: " + decodedToken);
		this.setDecodedAuthenticationToken(decodedToken);
	}

	fetchFirmwareVersionFromDevice() {
		XmlHttp.Get(`http://${controller.ip}/xled/v1/fw/version`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const firmwareVersionPacket = JSON.parse(xhr.response);
				device.log(`Device Firmware Version: ${firmwareVersionPacket.version}`);
				this.setFirmwareVersion(firmwareVersionPacket.version);
			}
		});
	}

	fetchDeviceBrightness() {
		XmlHttp.GetWithAuth(`http://${controller.ip}/xled/v1/led/out/brightness`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceBrightnessPacket = JSON.parse(xhr.response);
				device.log(`Device Brightness Packet Code: ${deviceBrightnessPacket.code}`);
				device.log(`Device Brightness Value: ${deviceBrightnessPacket.value}`);
				device.log(`Device Brightness Mode: ${deviceBrightnessPacket.mode }`);

				if(deviceBrightnessPacket.mode === "enabled") {
					this.setPreviousDeviceBrightness(deviceBrightnessPacket.value);
				}
			}
		});
	}

	setDeviceBrightness(mode = "enabled", type = "A", value = 100) {
		XmlHttp.PostWithAuth(`http://${controller.ip}/xled/v1/led/out/brightness`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceBrightnessPacket = JSON.parse(xhr.response);
				device.log(`Device Brightness Set Packet Code: ${deviceBrightnessPacket.code}`);
			}
		}, {"mode" : mode, "type" : type, "value": value});
	}

	fetchDeviceLEDEffects() {
		XmlHttp.GetWithAuth(`http://${controller.ip}/xled/v1/led/effects`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceSupportedEffectPacket = JSON.parse(xhr.response);
				device.log(`Device Supported Effects IDs: ${deviceSupportedEffectPacket.unique_ids}`);
				device.log(`Device Number of Supported Effects: ${deviceSupportedEffectPacket.effects_number}`);
			}
		});
	}

	fetchCurrentLEDEffect() {
		XmlHttp.GetWithAuth(`http://${controller.ip}/xled/v1/led/effects/current`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceCurrentEffectPacket = JSON.parse(xhr.response);
				device.log(`Device Current Effect: ${deviceCurrentEffectPacket.preset_id}`);
				device.log(`Device Current Effect Unique ID: ${deviceCurrentEffectPacket.unique_id}`);
			}
		});
	}

	fetchLEDMode(statusCheck = false) {
		let packetStatus = "undefined";
		XmlHttp.GetWithAuth(`http://${controller.ip}/xled/v1/led/mode`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceLEDModePacket = JSON.parse(xhr.response);
				packetStatus = this.statusCodes[deviceLEDModePacket.code];

				if(!statusCheck) { device.log(`Device Current Mode: ${deviceLEDModePacket.mode}`); }

				if(deviceLEDModePacket.mode !== "rt") { packetStatus = "Incorrect Mode"; }
			}
		});

		return packetStatus;
	}

	setLEDMode(LEDMode = "color") {
		XmlHttp.PostWithAuth(`http://${controller.ip}/xled/v1/led/mode`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceCurrentEffectSetPacket = JSON.parse(xhr.response);
				device.log(`Device Mode Set Packet Code: ${deviceCurrentEffectSetPacket.code}`);
			}
		}, {"mode" : LEDMode});
	}

	setCurrentLEDEffect(preset_id = 0) {
		XmlHttp.PostWithAuth(`http://${controller.ip}/xled/v1/led/effects/current`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceCurrentEffectSetPacket = JSON.parse(xhr.response);
				device.log(`Device Current Effect Set Packet Code: ${deviceCurrentEffectSetPacket.code}`);
			}
		}, {"preset_id" : preset_id});
	}

	fetchDeviceInformation() {
		XmlHttp.Get(`http://${controller.ip}/xled/v1/gestalt`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceInformationPacket = JSON.parse(xhr.response);
				//device.log(`Device Information Packet: ${Object.keys(deviceInformationPacket)}`);
				device.log(`Device Product Name: ${deviceInformationPacket.product_name}`);
				device.log(`Device Hardware Version: ${deviceInformationPacket.hardware_version}`);
				device.log(`Device Bytes Per LED: ${deviceInformationPacket.bytes_per_led}`);
				device.log(`Device Hardware ID: ${deviceInformationPacket.hw_id}`);
				device.log(`Device LED Type: ${deviceInformationPacket.led_type}`);
				device.log(`Device Product Code: ${deviceInformationPacket.product_code}`);
				device.log(`Device Name: ${deviceInformationPacket.device_name}`);
				device.log(`Device Number of LEDs: ${deviceInformationPacket.number_of_led}`);
				this.setNumberOfBytesPerLED(deviceInformationPacket.bytes_per_led);
				this.setNumberOfLEDs(deviceInformationPacket.number_of_led);
				this.setHardwareRevision(deviceInformationPacket.hardware_version);
				device.setName(deviceInformationPacket.device_name);
				this.setImageFromSKU(deviceInformationPacket.product_code);
			}
		});
	}

	fetchDeviceLayoutType() {
		XmlHttp.GetWithAuth(`http://${controller.ip}/xled/v1/led/layout/full`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceLayoutPacket = JSON.parse(xhr.response);
				device.log(`Device Layout Packet Code: ${deviceLayoutPacket.code}`);

				device.log(`Device Layout Source: ${deviceLayoutPacket.source}`);

				const xRoundingArray = [];
				const yRoundingArray = [];

				// Clean the device
				const channelsToRemove = device.getChannelNames();

				for (let i = 0; i < channelsToRemove.length; i++) {
					device.removeChannel(channelsToRemove[i]);
				}

				device.removeProperty("xScale")
				device.removeProperty("yScale")

				if(manualLEDMode){
					device.setSize([1,1])
					device.setControllableLeds([], []);
					device.log("Manual LED Mode enabled, creating channel...")
					device.addChannel(`Channel 1`, deviceLayoutPacket.coordinates.length);
					device.channel(`Channel 1`).SetLedLimit(deviceLayoutPacket.coordinates.length);
					device.SetLedLimit(deviceLayoutPacket.coordinates.length);
					return;
				}

				device.addProperty({property:"xScale", group: "", label: "Width Scale", step: "1", type: "number", min: "1", max: "10", default: "5"});
				device.addProperty({property:"yScale", group: "", label: "Height Scale", step: "1", type: "number", min: "1", max: "10", default: "5"});

				if(deviceLayoutPacket.source === "3d") {
					for(const coordinate in deviceLayoutPacket.coordinates) {
						const XCoordinate = deviceLayoutPacket.coordinates[coordinate].x;
						const YCoordinate = deviceLayoutPacket.coordinates[coordinate].z;
						xRoundingArray.push(XCoordinate);
						yRoundingArray.push(YCoordinate);
					}
				} else if(deviceLayoutPacket.source === "2d") {
					for(const coordinate in deviceLayoutPacket.coordinates) {
						const XCoordinate = deviceLayoutPacket.coordinates[coordinate].x;
						const YCoordinate = deviceLayoutPacket.coordinates[coordinate].z;
						xRoundingArray.push(XCoordinate);
						yRoundingArray.push(YCoordinate);
					}
				}

				device.log(`X Max: ${Math.max(...xRoundingArray)}`);
				device.log(`X Min: ${Math.min(...xRoundingArray)}`);
				device.log(`Y Max: ${Math.max(...yRoundingArray)}`);
				device.log(`Y Min: ${Math.min(...yRoundingArray)}`);

				this.configureDeviceLayout(deviceLayoutPacket, Math.max(...xRoundingArray), Math.max(...yRoundingArray));
			}
		});
	}

	configureDeviceLayout(deviceLayoutPacket, xMax, yMax) {
		const vLedNames = [];
		const vLedPositions = [];

		this.setvLedNames(vLedNames);
		this.setvLedPositions(vLedPositions);

		if(deviceLayoutPacket.source === "3d") {
			for(let coordinate = 0; coordinate < Object.keys(deviceLayoutPacket.coordinates).length; coordinate++) {
				const XCoordinate = Math.round((deviceLayoutPacket.coordinates[coordinate].x+1) / xMax * (5*xScale));
				const YCoordinate = Math.round((deviceLayoutPacket.coordinates[coordinate].z+1) / yMax * (5*yScale));
				vLedPositions.push([XCoordinate, YCoordinate]);
				vLedNames.push(`LED ${coordinate+1}`);
			}
		} else if(deviceLayoutPacket.source === "2d") {
			for(let coordinate = 0; coordinate < Object.keys(deviceLayoutPacket.coordinates).length; coordinate++) {
				const XCoordinate = Math.round((deviceLayoutPacket.coordinates[coordinate].x+1) / xMax * (5*xScale));
				const YCoordinate = Math.round((deviceLayoutPacket.coordinates[coordinate].y+1) / yMax * (5*yScale));
				vLedPositions.push([XCoordinate, YCoordinate]);
				vLedNames.push(`LED ${coordinate+1}`);
			}
		}

		this.setvLedNames(vLedNames);
		this.setvLedPositions(vLedPositions);

		// Find the highest X and Y
		const maxX = Math.max(...vLedPositions.map(pos => pos[0])) + 1;
  		const maxY = Math.max(...vLedPositions.map(pos => pos[1])) + 1;

		console.log(`X: ${maxX} / Y: ${maxY}`)

		device.setSize([maxX, maxY]);
		device.setControllableLeds(this.getvLedNames(), this.getvLedPositions());
	}

	deviceLogin() {
		const challengeInput = base64.Encode(Array.from({length: 32}, () => Math.floor(Math.random() * 32)));
		XmlHttp.Post(`http://${controller.ip}/xled/v1/login`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceLoginPacket = JSON.parse(xhr.response);
				device.log(`Authentication Token: ${deviceLoginPacket.authentication_token}`);
				device.log(`Challenge Response: ${deviceLoginPacket["challenge-response"]}`);
				this.setAuthenticationToken(deviceLoginPacket.authentication_token);
				this.setChallengeResponse(deviceLoginPacket["challenge-response"]);
			}
		}, {"challenge" : challengeInput});
	}

	verifyToken(token, challenge_response) {
		XmlHttp.PostWithAuth(`http://${controller.ip}/xled/v1/verify`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				device.log(`Token Verification Response Code: ${this.statusCodes[JSON.parse(xhr.response).code]}`);
			}
		}, {"challenge-response" : challenge_response}, token);
	}

	sendGen1RTFrame(numberOfLEDs, RGBData) {
		udp.send(controller.ip, 7777, [0x01].concat(this.getDecodedAuthenticationToken()).concat(numberOfLEDs).concat(RGBData)); //I Require users
	}
	sendGen2RTFrame(numberOfLEDs, RGBData) {
		udp.send(controller.ip, 7777, [0x02].concat(this.getDecodedAuthenticationToken()).concat(numberOfLEDs).concat(RGBData)); //I Still Require Users. Both of these should work but I need to do some tinkering.
	}
	sendGen3RTFrame(packetIDX, RGBData) {
		udp.send(controller.ip, 7777, [0x03].concat(this.getDecodedAuthenticationToken()).concat([0x00, 0x00, packetIDX]).concat(RGBData));
	}
}

const Twinkly = new TwinklyProtocol();

class TwinklyController{
	constructor(value){
		this.updateWithValue(value);
		this.authToken = "";

		this.initialized = false;
	}

	updateWithValue(value){
		this.id = value.id;
		this.port = value.port;
		this.ip = value.ip;
		this.name = value.name;
		this.paired = value.paired;
		this.deviceImage = value.deviceImage;
		this.model = value.model;

		this.cacheControllerInfo(value);

		service.updateController(this);
	}

	update(){
		if(!this.initialized){
			this.initialized = true;
			service.updateController(this);
		}
	}

	login() {
		const challengeInput = encode(Array.from({length: 32}, () => Math.floor(Math.random() * 32)));

		XmlHttp.Post(`http://${this.ip}/xled/v1/login`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				const deviceLoginPacket = JSON.parse(xhr.response);
				service.log(`Authentication Token: ${deviceLoginPacket.authentication_token}`);
				service.log(`Challenge Response: ${deviceLoginPacket["challenge-response"]}`);
				service.log(`Login Return Code: ${deviceLoginPacket.code}`);

				this.authenticate(deviceLoginPacket["challenge-response"], deviceLoginPacket.authentication_token);
			}
		}, {"challenge" : challengeInput});
	}

	authenticate(challengeResponse, authToken) {
		XmlHttp.PostWithAuth(`http://${this.ip}/xled/v1/verify`, (xhr) => {
			if(xhr.readyState === 4 && xhr.status === 200) {
				if(JSON.parse(xhr.response).code === 1000) {
					this.authToken = authToken;
				}
			}
		}, {"challenge-response" : challengeResponse}, authToken);
	}

	cacheControllerInfo(value){
		discovery.cache.Add(
			value.id, {
				name: value.name,
				port: value.port,
				ip: value.ip,
				id: value.id,
				deviceImage: value.deviceImage,
				model: value.model,
				paired: value.paired,
				initialized: value.initialized
			}
		);
	}
}

class IPCache{
	constructor(){
		this.cacheMap = new Map();
		this.persistanceId = "ipCache";
		this.persistanceKey = "cache";

		this.PopulateCacheFromStorage();
	}
	Add(key, value){
		service.log(`Adding ${key} to Cache...`);

		this.cacheMap.set(key, value);
		this.Persist();
	}

	Remove(key){
		this.cacheMap.delete(key);
		this.Persist();
	}
	Has(key){
		return this.cacheMap.has(key);
	}
	Get(key){
		return this.cacheMap.get(key);
	}
	Entries(){
		return this.cacheMap.entries();
	}

	PurgeCache() {
		service.removeSetting(this.persistanceId, this.persistanceKey);
		service.log("Purging cache from storage!");
	}

	PopulateCacheFromStorage(){
		service.log("Populating cache from storage...");

		const storage = service.getSetting(this.persistanceId, this.persistanceKey);

		if(storage === undefined){
			service.log(`Cache is empty...`);

			return;
		}

		let mapValues;

		try{
			mapValues = JSON.parse(storage);
		}catch(e){
			service.log(e);
		}

		if(mapValues === undefined){
			service.log("Failed to load cache from storage! Cache is invalid!");

			return;
		}

		if(mapValues.length === 0){
			service.log(`Cache is empty...`);
		}

		this.cacheMap = new Map(mapValues);
	}

	Persist(){
		service.log("Saving cache...");
		service.saveSetting(this.persistanceId, this.persistanceKey, JSON.stringify(Array.from(this.cacheMap.entries())));
	}

	DumpCache(){
		for(const [key, value] of this.cacheMap.entries()){
			service.log([key, value]);
		}
	}
}