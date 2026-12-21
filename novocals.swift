// Spotify without the singer: captures Spotify's music, removes the voice with Demucs
// (demucs_stream.py, next to this file) and plays the rest exactly DELAY seconds later.
// Usage: swift novocals.swift      (Ctrl-C to stop; Spotify then plays normally again)
// The karaoke screen reads the delay from demucs_stream.py, starts each song DELAY seconds
// early during its countdown, and shifts the lyrics to match.
// Only Spotify's main process is captured: the countdown beeps come from its helper
// process, so they stay live.
import AVFoundation
import CoreAudio

let DELAY = 7.0  // seconds; must cover 3 s chunk + 1.9 s lookahead + about 0.5 s of work
setvbuf(stdout, nil, _IONBF, 0)
func die(_ m: String) -> Never { print(m); exit(1) }
func addr(_ sel: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}
func get<T>(_ obj: AudioObjectID, _ sel: AudioObjectPropertySelector, _ initial: T) -> T {
  var a = addr(sel), v = initial, size = UInt32(MemoryLayout<T>.size)
  AudioObjectGetPropertyData(obj, &a, 0, nil, &size, &v)
  return v
}
let sys = AudioObjectID(kAudioObjectSystemObject)

// 1. Start the separator and wait until its model is loaded.
let py = Process()
py.executableURL = URL(fileURLWithPath: "/opt/homebrew/bin/uv")
let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("demucs_stream.py").path
py.arguments = ["run", "-q", "--python", "3.11", "--with", "demucs", "--with", "soundfile", "--with", "torchaudio<2.9", "python", script, String(DELAY)]
let toPy = Pipe(), fromPy = Pipe()
py.standardInput = toPy
py.standardOutput = fromPy
print("Loading Demucs (first time: a few minutes to download)...")
do { try py.run() } catch { die("Could not start uv: \(error)") }
func read(_ n: Int) -> Data {
  var d = Data()
  while d.count < n {
    guard let more = try? fromPy.fileHandleForReading.read(upToCount: n - d.count), !more.isEmpty else { die("Demucs stopped.") }
    d += more
  }
  return d
}
if read(4) != Data("RDY!".utf8) { die("Demucs did not start.") }

// 2. Capture Spotify's main process and mute its direct sound.
var a = addr(kAudioHardwarePropertyProcessObjectList), size: UInt32 = 0
AudioObjectGetPropertyDataSize(sys, &a, 0, nil, &size)
var procs = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
AudioObjectGetPropertyData(sys, &a, 0, nil, &size, &procs)
let spotify = procs.filter { (get($0, kAudioProcessPropertyBundleID, "" as CFString) as String) == "com.spotify.client" }
if spotify.isEmpty { die("Spotify is not running, or has not played anything yet. Play a song, then start again.") }
let tapDesc = CATapDescription(stereoMixdownOfProcesses: spotify)
tapDesc.muteBehavior = .mutedWhenTapped
tapDesc.isPrivate = true
var tap = AudioObjectID(kAudioObjectUnknown)
var err = AudioHardwareCreateProcessTap(tapDesc, &tap)
if err != noErr { die("Could not capture Spotify (error \(err)). Allow system audio recording in System Settings > Privacy & Security.") }
let aggDesc: [String: Any] = [
  kAudioAggregateDeviceNameKey: "Karaoke Spotify tap",
  kAudioAggregateDeviceUIDKey: UUID().uuidString,
  kAudioAggregateDeviceIsPrivateKey: true,
  kAudioAggregateDeviceTapAutoStartKey: true,
  kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: tapDesc.uuid.uuidString, kAudioSubTapDriftCompensationKey: true]],
]
var agg = AudioObjectID(kAudioObjectUnknown)
err = AudioHardwareCreateAggregateDevice(aggDesc as CFDictionary, &agg)
if err != noErr { die("Could not create the capture device (error \(err)).") }
var tapFmt = get(tap, kAudioTapPropertyFormat, AudioStreamBasicDescription())
let fmt = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 2)!
guard let inFmt = AVAudioFormat(streamDescription: &tapFmt), let conv = AVAudioConverter(from: inFmt, to: fmt) else { die("Cannot convert the Spotify capture to 44.1 kHz.") }

// 3. Player: chunk k (3 s) is scheduled at k * 3 s on a timeline that starts DELAY after
// the first captured sample, so every sample comes out exactly DELAY late.
let engine = AVAudioEngine()
let player = AVAudioPlayerNode()
engine.attach(player)
engine.connect(player, to: engine.mainMixerNode, format: fmt)
NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { _ in
  die("Speakers changed. Stop and start this program again.")
}
do { try engine.start() } catch { die("Could not start the speakers: \(error)") }

let chunk = 3 * 44100
Thread {
  var k = 0
  while true {
    let d = read(chunk * 8)
    let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(chunk))!
    buf.frameLength = AVAudioFrameCount(chunk)
    d.withUnsafeBytes { raw in
      let s = raw.bindMemory(to: Float.self)
      for i in 0..<chunk { buf.floatChannelData![0][i] = s[2 * i]; buf.floatChannelData![1][i] = s[2 * i + 1] }
    }
    let at = AVAudioFramePosition(k * chunk)
    if let t = player.lastRenderTime, let now = player.playerTime(forNodeTime: t), now.sampleTime > at {
      print("Demucs was \(Int(now.sampleTime - at) * 1000 / 44100) ms late: the music is now behind the lyrics.")
    }
    player.scheduleBuffer(buf, at: AVAudioTime(sampleTime: at, atRate: 44100))
    k += 1
  }
}.start()

// 4. Capture: resample to 44.1 kHz and send to Demucs.
var started = false
var ioProc: AudioDeviceIOProcID?
err = AudioDeviceCreateIOProcIDWithBlock(&ioProc, agg, DispatchQueue(label: "novocals")) { _, inData, inTime, _, _ in
  guard let buf = AVAudioPCMBuffer(pcmFormat: inFmt, bufferListNoCopy: inData) else { return }
  if !started {
    started = true
    player.play(at: AVAudioTime(hostTime: inTime.pointee.mHostTime + AVAudioTime.hostTime(forSeconds: DELAY)))
  }
  let res = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(Double(buf.frameLength) * 44100 / inFmt.sampleRate) + 64)!
  var given = false
  conv.convert(to: res, error: nil) { _, status in
    status.pointee = given ? .noDataNow : .haveData
    defer { given = true }
    return given ? nil : buf
  }
  let n = Int(res.frameLength)
  var inter = [Float](repeating: 0, count: 2 * n)
  for i in 0..<n { inter[2 * i] = res.floatChannelData![0][i]; inter[2 * i + 1] = res.floatChannelData![1][i] }
  inter.withUnsafeBytes { toPy.fileHandleForWriting.write(Data($0)) }
}
if err != noErr { die("Could not read the capture device (error \(err)).") }
err = AudioDeviceStart(agg, ioProc)
if err != noErr { die("Could not start the capture (error \(err)).") }
signal(SIGINT) { _ in py.terminate(); exit(0) }
print("Running. Music comes out \(DELAY) s late, without the singer. Ctrl-C to stop.")
dispatchMain()
