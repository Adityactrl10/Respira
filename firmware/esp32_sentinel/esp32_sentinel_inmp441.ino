/*
 * Respira — ESP32 Nocturnal Asthma Sentinel (INMP441 Digital I2S Edition)
 * -----------------------------------------------------------------------
 * Compatible with INMP441 omnidirectional digital MEMS microphone.
 *
 * Wiring:
 *   INMP441 VDD -> ESP32 3V3
 *   INMP441 GND -> ESP32 GND
 *   INMP441 L/R -> ESP32 GND (selects Left channel mono)
 *   INMP441 WS  -> ESP32 GPIO 25
 *   INMP441 SCK -> ESP32 GPIO 33
 *   INMP441 SD  -> ESP32 GPIO 32
 *
 * Streams lightweight JSON events over USB Serial at 115200 baud.
 * ZERO raw audio leaves the ESP32 — only SNR telemetry & cough timestamps.
 */

#include <Arduino.h>
#include <driver/i2s.h>

#define I2S_WS   25
#define I2S_SCK  33
#define I2S_SD   32
#define I2S_PORT I2S_NUM_0
#define LED_PIN  2

const int SAMPLE_RATE = 16000;
const int CHUNK_SAMPLES = 512; // ~32ms per chunk
int32_t i2sBuffer[CHUNK_SAMPLES];

const float COUGH_SNR_THRESHOLD = 3.2;
const unsigned long MIN_BURST_MS = 65;
const unsigned long MAX_BURST_MS = 700;
const unsigned long COOLDOWN_MS = 950;
const unsigned long TELEMETRY_MS = 220;

float noiseFloor = 250.0;
bool inBurst = false;
unsigned long burstStartMs = 0;
int burstPeak = 0;
float burstMaxSnr = 0;
unsigned long lastCoughMs = 0;
unsigned long lastTelemetryMs = 0;

void setupI2S() {
  const i2s_config_t i2s_config = {
    .mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_RX),
    .sample_rate = SAMPLE_RATE,
    .bits_per_sample = I2S_BITS_PER_SAMPLE_32BIT,
    .channel_format = I2S_CHANNEL_FMT_ONLY_LEFT,
    .communication_format = I2S_COMM_FORMAT_STAND_I2S,
    .intr_alloc_flags = ESP_INTR_FLAG_LEVEL1,
    .dma_buf_count = 4,
    .dma_buf_len = CHUNK_SAMPLES,
    .use_apll = false,
    .tx_desc_auto_clear = false,
    .fixed_mclk = 0
  };

  const i2s_pin_config_t pin_config = {
    .bck_io_num = I2S_SCK,
    .ws_io_num = I2S_WS,
    .data_out_num = I2S_PIN_NO_CHANGE,
    .data_in_num = I2S_SD
  };

  i2s_driver_install(I2S_PORT, &i2s_config, 0, NULL);
  i2s_set_pin(I2S_PORT, &pin_config);
  i2s_zero_dma_buffer(I2S_PORT);
}

void setup() {
  Serial.begin(115200);
  delay(200);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);
  setupI2S();
  Serial.println("{\"type\":\"ready\",\"mode\":\"inmp441-i2s\",\"sampleRate\":16000}");
}

void loop() {
  size_t bytesRead = 0;
  i2s_read(I2S_PORT, &i2sBuffer, sizeof(i2sBuffer), &bytesRead, portMAX_DELAY);
  int samplesRead = bytesRead / sizeof(int32_t);
  if (samplesRead <= 0) return;

  double sumSq = 0;
  int framePeak = 0;
  for (int i = 0; i < samplesRead; i++) {
    // Shift 24-bit signed sample down for clean dynamic range
    int32_t s = i2sBuffer[i] >> 14;
    int absS = abs(s);
    if (absS > framePeak) framePeak = absS;
    sumSq += (double)s * (double)s;
  }

  float rms = sqrt(sumSq / samplesRead);

  if (rms < noiseFloor * 1.4) {
    noiseFloor = noiseFloor * 0.92 + rms * 0.08;
  } else {
    noiseFloor = noiseFloor * 0.995 + rms * 0.005;
  }
  if (noiseFloor < 40.0) noiseFloor = 40.0;

  float snr = rms / noiseFloor;
  unsigned long now = millis();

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

      delay(35);
      digitalWrite(LED_PIN, LOW);
    }
  }

  if ((now - lastTelemetryMs) >= TELEMETRY_MS) {
    lastTelemetryMs = now;
    Serial.print("{\"type\":\"level\",\"mode\":\"inmp441-i2s\",\"rms\":");
    Serial.print(rms, 1);
    Serial.print(",\"floor\":");
    Serial.print(noiseFloor, 1);
    Serial.print(",\"snr\":");
    Serial.print(snr, 2);
    Serial.println("}");
  }
}
