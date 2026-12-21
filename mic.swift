// Live microphone -> reverb -> speakers, for karaoke.
// Uses the Mac's default input (System Settings > Sound > Input) and default output.
// Run:  swift mic.swift [reverb 0-100, default 35] [voice volume 0-2, default 0.6] [apple]
// The reverb is Native Instruments Raum; add "apple" to use Apple's built-in plate reverb.
// Stop: Ctrl+C
import AVFoundation

setvbuf(stdout, nil, _IONBF, 0) // show messages at once, also when output goes to a file
let args = CommandLine.arguments
let wet = min(100, max(0, args.count > 1 ? Float(args[1]) ?? 35 : 35))
let volume = min(2, max(0, args.count > 2 ? Float(args[2]) ?? 0.6 : 0.6))

// macOS asks for microphone permission the first time.
let sem = DispatchSemaphore(value: 0)
var allowed = false
AVCaptureDevice.requestAccess(for: .audio) { allowed = $0; sem.signal() }
sem.wait()
guard allowed else {
  print("Microphone permission denied. Allow it in System Settings > Privacy & Security > Microphone.")
  exit(1)
}

let engine = AVAudioEngine()
let toStereo = AVAudioMixerNode() // converts the mono mic to stereo at the speakers' sample rate

// Reverb: Native Instruments Raum if it loads, otherwise Apple's built-in plate reverb.
func code(_ s: String) -> OSType { s.utf8.reduce(0) { $0 << 8 | OSType($1) } }
func loadRaum() -> AVAudioUnit? {
  let desc = AudioComponentDescription(componentType: code("aufx"), componentSubType: code("Ni$Q"),
    componentManufacturer: code("-NI-"), componentFlags: 0, componentFlagsMask: 0)
  let done = DispatchSemaphore(value: 0)
  var raum: AVAudioUnit?
  AVAudioUnit.instantiate(with: desc, options: []) { unit, _ in raum = unit; done.signal() }
  done.wait()
  // Knob positions (0-1) for a singing voice; the labels are what Raum shows for them.
  let knobs: [String: Float] = ["Mix": wet / 100, "Decay": 0.4 /* 2 s */, "Predelay": 0.2 /* 13 ms */, "Low Cut": 0.2]
  for p in raum?.auAudioUnit.parameterTree?.allParameters ?? [] {
    if let v = knobs[p.displayName] { p.value = v }
  }
  return raum
}
let useApple = args.count > 3 && args[3] == "apple"
let reverb: AVAudioNode
let reverbName: String
if !useApple, let raum = loadRaum() {
  reverb = raum; reverbName = "Raum"
} else {
  let plate = AVAudioUnitReverb()
  plate.loadFactoryPreset(.plate)
  plate.wetDryMix = wet
  reverb = plate; reverbName = "Apple plate"
}
engine.attach(toStereo)
engine.attach(reverb)
let ms = { (s: TimeInterval) in String(format: "%.0f ms", s * 1000) }

// (Re)build the chain mic -> stereo -> reverb -> speakers with the devices' current formats.
func start() {
  let input = engine.inputNode
  let inFormat = input.inputFormat(forBus: 0)
  guard inFormat.sampleRate > 0, inFormat.channelCount > 0 else { print("No microphone found."); return }
  // Small buffers keep the delay between singing and hearing as short as the devices allow.
  var frames: UInt32 = 128
  for unit in [input.audioUnit, engine.outputNode.audioUnit] {
    if let unit { AudioUnitSetProperty(unit, kAudioDevicePropertyBufferFrameSize, kAudioUnitScope_Global, 0, &frames, 4) }
  }
  let outRate = engine.outputNode.outputFormat(forBus: 0).sampleRate
  let stereo = AVAudioFormat(standardFormatWithSampleRate: outRate, channels: 2)!
  engine.connect(input, to: toStereo, format: inFormat)
  engine.connect(toStereo, to: reverb, format: stereo)
  engine.connect(reverb, to: engine.mainMixerNode, format: stereo)
  engine.mainMixerNode.outputVolume = volume
  do { try engine.start() } catch { print("Could not start audio: \(error.localizedDescription)"); return }
  print("Mic: \(Int(inFormat.sampleRate)) Hz, \(inFormat.channelCount) channel(s). Speakers: \(Int(outRate)) Hz. \(reverbName) reverb \(Int(wet))%, voice volume \(volume).")
  print("Delay reported by the devices: in \(ms(input.presentationLatency)), out \(ms(engine.outputNode.presentationLatency)). Bluetooth adds more that is not reported.")
}

// macOS stops the audio when a device changes (a Bluetooth mic switches to call mode after
// a few seconds, or a device is plugged in or out). Start again with the new format.
NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { _ in
  print("Audio device changed, restarting.")
  start()
}

start()
print("Running. Ctrl+C to stop.")
dispatchMain() // stay alive until stopped
