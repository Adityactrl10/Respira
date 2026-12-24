import type {
  CheckInEntry,
  CoughEvent,
  DailyAirQuality,
  InhalerLog,
  PatientProfile,
  PeakFlowReading,
  VitalsReading,
} from '../types';
import { computeActScore, onlyCoughs } from './analytics';

/**
 * Generates an interoperable HL7 FHIR R4 Bundle (collection) containing:
 * - Patient resource
 * - Observations (Heart Rate LOINC 8867-4, Respiratory Rate 9279-1, HRV 80404-7,
 *   Peak Flow 33452-4, Daily Cough Count, PM2.5 exposure)
 * - MedicationStatements (Rescue & Controller inhaler logs)
 * - QuestionnaireResponse (Weekly Check-In + ACT-inspired control score)
 */
export function buildFhirR4Bundle(params: {
  profile: PatientProfile;
  events: CoughEvent[];
  vitals: VitalsReading[];
  checkIns: CheckInEntry[];
  inhalerLogs: InhalerLog[];
  peakFlows: PeakFlowReading[];
  airQuality: DailyAirQuality[];
}): Record<string, unknown> {
  const { profile, events, vitals, checkIns, inhalerLogs, peakFlows, airQuality } = params;
  const nowIso = new Date().toISOString();
  const patientId = 'respira-patient-1';
  const entries: Array<Record<string, unknown>> = [];

  entries.push({
    fullUrl: `urn:uuid:${patientId}`,
    resource: {
      resourceType: 'Patient',
      id: patientId,
      name: [{ text: profile.name }],
      extension: [
        {
          url: 'https://respira.local/fhir/StructureDefinition/primary-condition',
          valueString: profile.condition,
        },
      ],
    },
  });

  // Confirmed/unflagged cough total observation
  const coughs = onlyCoughs(events);
  entries.push({
    fullUrl: 'urn:uuid:obs-cough-total',
    resource: {
      resourceType: 'Observation',
      status: 'final',
      category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'survey' }] }],
      code: {
        text: 'On-device cough event count (false positives excluded)',
      },
      subject: { reference: `Patient/${patientId}` },
      effectiveDateTime: nowIso,
      valueQuantity: { value: coughs.length, unit: 'coughs' },
    },
  });

  // Latest SCG+GCG vitals (LOINC codes)
  const latestVitals = [...vitals].sort((a, b) => b.timestamp - a.timestamp)[0];
  if (latestVitals) {
    const dt = new Date(latestVitals.timestamp).toISOString();
    entries.push({
      fullUrl: `urn:uuid:obs-hr-${latestVitals.id}`,
      resource: {
        resourceType: 'Observation',
        status: 'final',
        category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'vital-signs' }] }],
        code: { coding: [{ system: 'http://loinc.org', code: '8867-4', display: 'Heart rate' }] },
        subject: { reference: `Patient/${patientId}` },
        effectiveDateTime: dt,
        valueQuantity: { value: latestVitals.heartRateBpm, unit: 'beats/min', system: 'http://unitsofmeasure.org', code: '/min' },
      },
    });
    if (latestVitals.breathingRateRpm > 0) {
      entries.push({
        fullUrl: `urn:uuid:obs-rr-${latestVitals.id}`,
        resource: {
          resourceType: 'Observation',
          status: 'final',
          category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'vital-signs' }] }],
          code: { coding: [{ system: 'http://loinc.org', code: '9279-1', display: 'Respiratory rate' }] },
          subject: { reference: `Patient/${patientId}` },
          effectiveDateTime: dt,
          valueQuantity: { value: latestVitals.breathingRateRpm, unit: 'breaths/min', system: 'http://unitsofmeasure.org', code: '/min' },
        },
      });
    }
    if (latestVitals.hrvRmssdMs && latestVitals.hrvRmssdMs > 0) {
      entries.push({
        fullUrl: `urn:uuid:obs-hrv-${latestVitals.id}`,
        resource: {
          resourceType: 'Observation',
          status: 'final',
          code: { coding: [{ system: 'http://loinc.org', code: '80404-7', display: 'R-R interval.standard deviation (HRV RMSSD)' }] },
          subject: { reference: `Patient/${patientId}` },
          effectiveDateTime: dt,
          valueQuantity: { value: latestVitals.hrvRmssdMs, unit: 'ms', system: 'http://unitsofmeasure.org', code: 'ms' },
        },
      });
    }
  }

  // Latest Peak Expiratory Flow (LOINC 33452-4)
  const latestPef = [...peakFlows].sort((a, b) => b.timestamp - a.timestamp)[0];
  if (latestPef) {
    entries.push({
      fullUrl: `urn:uuid:obs-pef-${latestPef.id}`,
      resource: {
        resourceType: 'Observation',
        status: 'final',
        code: { coding: [{ system: 'http://loinc.org', code: '33452-4', display: 'Peak expiratory flow rate' }] },
        subject: { reference: `Patient/${patientId}` },
        effectiveDateTime: new Date(latestPef.timestamp).toISOString(),
        valueQuantity: { value: latestPef.valueLpm, unit: 'L/min', system: 'http://unitsofmeasure.org', code: 'L/min' },
      },
    });
  }

  // Latest PM2.5 exposure
  const latestAqi = airQuality[airQuality.length - 1];
  if (latestAqi) {
    entries.push({
      fullUrl: `urn:uuid:obs-pm25-${latestAqi.dateKey}`,
      resource: {
        resourceType: 'Observation',
        status: 'final',
        code: { text: `Ambient PM2.5 (${latestAqi.cityLabel})` },
        subject: { reference: `Patient/${patientId}` },
        effectiveDateTime: `${latestAqi.dateKey}T12:00:00Z`,
        valueQuantity: { value: latestAqi.pm25, unit: 'ug/m3', system: 'http://unitsofmeasure.org', code: 'ug/m3' },
      },
    });
  }

  // Inhaler MedicationStatements (latest 20)
  for (const log of [...inhalerLogs].sort((a, b) => b.timestamp - a.timestamp).slice(0, 20)) {
    entries.push({
      fullUrl: `urn:uuid:med-${log.id}`,
      resource: {
        resourceType: 'MedicationStatement',
        status: 'completed',
        medicationCodeableConcept: {
          text: log.doseType === 'rescue' ? 'Rescue Inhaler (SABA)' : 'Controller Inhaler (ICS/LABA)',
        },
        subject: { reference: `Patient/${patientId}` },
        effectiveDateTime: new Date(log.timestamp).toISOString(),
        dosage: [{ text: `${log.puffs} puff(s)${log.notes ? ` — ${log.notes}` : ''}` }],
      },
    });
  }

  // Latest QuestionnaireResponse + ACT-inspired control score
  const latestCi = [...checkIns].sort((a, b) => b.timestamp - a.timestamp)[0];
  if (latestCi) {
    const act = computeActScore(checkIns, inhalerLogs);
    entries.push({
      fullUrl: `urn:uuid:qr-${latestCi.id}`,
      resource: {
        resourceType: 'QuestionnaireResponse',
        status: 'completed',
        subject: { reference: `Patient/${patientId}` },
        authored: new Date(latestCi.timestamp).toISOString(),
        item: [
          { linkId: 'frequency', text: 'Cough bout frequency (1-5)', answer: [{ valueInteger: latestCi.frequencyScore }] },
          { linkId: 'sleep', text: 'Sleep disruption (1-5)', answer: [{ valueInteger: latestCi.sleepDisruptionScore }] },
          { linkId: 'daily-tasks', text: 'Daily task impact (1-5)', answer: [{ valueInteger: latestCi.dailyTaskImpactScore }] },
          { linkId: 'energy', text: 'Energy score (1-5)', answer: [{ valueInteger: latestCi.energyScore }] },
          ...(act.score !== null
            ? [{ linkId: 'act-composite', text: `ACT-inspired composite (${act.label})`, answer: [{ valueInteger: act.score }] }]
            : []),
        ],
      },
    });
  }

  return {
    resourceType: 'Bundle',
    id: `respira-export-${Date.now()}`,
    type: 'collection',
    timestamp: nowIso,
    entry: entries,
  };
}
