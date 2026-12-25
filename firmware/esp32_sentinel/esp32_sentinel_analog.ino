/*
 * Respira — ESP32 Nocturnal Asthma Sentinel (Analog Mic Edition)
 * --------------------------------------------------------------
 * Compatible with breadboard analog microphone modules:
 *   - MAX9814 (recommended — built-in AGC!)
 *   - KY-037 / KY-038 (connect AO pin, NOT DO)
 *   - MAX4466 / Electret preamp
 *
 * Wiring:
 *   Mic VCC / VDD -> ESP32 3V3
 *   Mic GND       -> ESP32 GND
 *   Mic OUT / AO  -> ESP32 GPIO 34 (ADC1, input-only)
 *
 * Streams lightweight JSON events over USB Serial at 115200 baud.
 * ZERO raw audio leaves the ESP32 — only SNR telemetry & cough timestamps.
 */

#include <Arduino.h>

const int MIC_PIN = 34;
const int LED_PIN = 2; // Onboard blue LED on most ESP32 DevKits

const int FRAME_SAMPLES = 160;        // ~160ms analysis frame at ~1 kHz effective polling
const float COUGH_SNR_THRESHOLD = 3.2; // Raise to 3.8 if noisy room; lower to 2.6 if quiet mic
const unsigned long MIN_BURST_MS = 70;
const unsigned long MAX_BURST_MS = 700;
const unsigned long COOLDOWN_MS = 950;
const unsigned long TELEMETRY_MS = 220;

float dcOffset = 2048.0;
float noiseFloor = 45.0;
bool inBurst = false;
unsigned long burstStartMs = 0;
int burstPeak = 0;
float burstMaxSnr = 0;
unsigned long lastCoughMs = 0;
unsigned long lastTelemetryMs = 0;

void setup() {
  Serial.begin(115200);
  delay(200);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);
  analogReadResolution(12);
  analogSetPinAttenuation(MIC_PIN, ADC_11db);

  // Calibrate initial DC center offset
  long sum = 0;
  for (int i = 0; i < 256; i++) {
    sum += analogRead(MIC_PIN);
    delayMicroseconds(500);
  }
  dcOffset = sum / 256.0;

  Serial.println("{\"type\":\"ready\",\"mode\":\"analog\",\"pin\":34}");
}

void loop() {
  double sumSq = 0;
  int framePeak = 0;

  for (int i = 0; i < FRAME_SAMPLES; i++) {
    int raw = analogRead(MIC_PIN);
    // Track slow DC center drift
    dcOffset = dcOffset * 0.996 + raw * 0.004;
    float ac = raw - dcOffset;
    int absAc = (int)fabs(ac);
    if (absAc > framePeak) framePeak = absAc;
    sumSq += ac * ac;
    delayMicroseconds(500); // ~1.2–1.5 kHz envelope sampling
  }

  float rms = sqrt(sumSq / FRAME_SAMPLES);

  // Adaptive ambient noise floor (fast down, slow up so coughs don't raise floor)
  if (rms < noiseFloor * 1.4) {
    noiseFloor = noiseFloor * 0.92 + rms * 0.08;
  } else {
    noiseFloor = noiseFloor * 0.995 + rms * 0.005;
  }
  if (noiseFloor < 18.0) noiseFloor = 18.0;

  float snr = rms / noiseFloor;
  unsigned long now = millis();

  // Short-impulse cough burst state machine (rejects long continuous talking/music!)
  if (snr >= COUGH_SNR_THRESHOLD) {
    if (!inBurst) {
      inBurst = true;
      burstStartMs = now;
      burstPeak = framePeak;
      burstMaxSnr = snr;
    } else {
      if (framePeak > burstPeak) burstPeak = framePeak;
      if (snr > burstMaxSnr) burstMaxSnr = snr;
    }
  } else if (inBurst) {
    unsigned long durMs = now - burstStartMs;
    inBurst = false;

    if (durMs >= MIN_BURST_MS && durMs <= MAX_BURST_MS && (now - lastCoughMs) >= COOLDOWN_MS) {
      lastCoughMs = now;
      float conf = min(0.97f, max(0.35f, (burstMaxSnr - 1.5f) / 4.2f));
      digitalWrite(LED_PIN, HIGH);

      Serial.print("{\"type\":\"cough\",\"conf\":");
      Serial.print(conf, 2);
      Serial.print(",\"snr\":");
      Serial.print(burstMaxSnr, 2);
      Serial.print(",\"peak\":");
      Serial.print(burstPeak);
      Serial.print(",\"durMs\":");
      Serial.print(durMs);
      Serial.println("}");

      delay(40);
      digitalWrite(LED_PIN, LOW);
    }
  }

  // Heartbeat telemetry packet for live Respira meter
  if ((now - lastTelemetryMs) >= TELEMETRY_MS) {
    lastTelemetryMs = now;
    Serial.print("{\"type\":\"level\",\"mode\":\"analog\",\"rms\":");
    Serial.print(rms, 1);
    Serial.print(",\"floor\":");
    Serial.print(noiseFloor, 1);
    Serial.print(",\"snr\":");
    Serial.print(snr, 2);
    Serial.println("}");
  }
}
