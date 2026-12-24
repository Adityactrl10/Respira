export type Lang = 'en' | 'hi';

const LANG_KEY = 'respira.v3.lang';

export function loadLang(): Lang {
  try {
    return localStorage.getItem(LANG_KEY) === 'hi' ? 'hi' : 'en';
  } catch {
    return 'en';
  }
}

export function saveLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // Ignore storage errors
  }
}

export interface UiStrings {
  appTagline: string;
  privacyTitle: string;
  privacyNote: string;
  nav: {
    summary: string;
    tracker: string;
    vitals: string;
    inhaler: string;
    report: string;
  };
  navShort: {
    summary: string;
    tracker: string;
    vitals: string;
    inhaler: string;
    report: string;
  };
  greeting: string;
  startLiveTracking: string;
  clearData: string;
  callEmergency: string;
  zones: {
    green: { label: string; headline: string; steps: string[] };
    yellow: { label: string; headline: string; steps: string[] };
    red: { label: string; headline: string; steps: string[] };
  };
  cards: {
    todayCoughs: string;
    weekAvg: string;
    nocturnalShare: string;
    longestLull: string;
    liveAqi: string;
    flareRisk: string;
  };
  inhaler: {
    title: string;
    subtitle: string;
    coachTitle: string;
    coachIdle: string;
    startGuide: string;
    stopGuide: string;
    voiceOn: string;
    voiceOff: string;
    steps: Array<{ label: string; detail: string; spoken: string; seconds: number }>;
  };
  scg: {
    title: string;
    subtitle: string;
    placePrompt: string;
    voiceCountdown: string;
    voiceStarted: string;
    voiceComplete: string;
    voiceOn: string;
    voiceOff: string;
    modeScg: string;
    modeFinger: string;
    fingerSubtitle: string;
    fingerPlace: string;
    fingerVoiceStart: string;
    fingerVoiceComplete: string;
  };
}

export const STRINGS: Record<Lang, UiStrings> = {
  en: {
    appTagline: 'Respiratory Monitor',
    privacyTitle: 'On-Device Privacy',
    privacyNote: 'Audio and chest sensor data stay strictly inside your browser. Zero raw data uploaded.',
    nav: {
      summary: 'Summary',
      tracker: 'Live Cough',
      vitals: 'SCG Scan',
      inhaler: 'Care Log',
      report: 'Doctor Brief',
    },
    navShort: {
      summary: 'Summary',
      tracker: 'Cough',
      vitals: 'SCG',
      inhaler: 'Care',
      report: 'Report',
    },
    greeting: 'Good to see you',
    startLiveTracking: 'Start Live Tracking',
    clearData: 'Clear Data',
    callEmergency: 'Call Emergency Contact',
    zones: {
      green: {
        label: 'Green Zone · Doing Well',
        headline: 'Breathing and symptom control are currently within your target zone.',
        steps: [
          'Continue your regular controller medication routine as prescribed.',
          'Check the 48-hour air quality forecast before outdoor exercise.',
          'Log weekly check-ins and occasional SCG / Peak Flow baselines.',
        ],
      },
      yellow: {
        label: 'Yellow Zone · Caution',
        headline: 'Early flare warning — step up monitoring and avoid known triggers.',
        steps: [
          'Keep your rescue inhaler within reach at all times today.',
          'Stay indoors when PM2.5 is elevated; keep windows closed during peak haze.',
          'Re-check your peak flow, cough count, and nighttime awakening tonight.',
          'Message your clinician if rescue use continues exceeding 2× per week.',
        ],
      },
      red: {
        label: 'Red Zone · Medical Alert',
        headline: 'Symptoms or readings show significant flare risk — act promptly.',
        steps: [
          'Use your prescribed quick-relief (rescue) medication as directed.',
          'Sit upright, use slow pursed-lip breathing, and move away from smoke/dust.',
          'Contact your doctor or seek urgent care if breathing does not improve quickly.',
          'Share your Doctor Brief / FHIR report with your clinician immediately.',
        ],
      },
    },
    cards: {
      todayCoughs: "Today's Coughs",
      weekAvg: '7-Day Avg / Day',
      nocturnalShare: 'Nocturnal Share',
      longestLull: 'Longest Lull Today',
      liveAqi: 'Live Air Quality',
      flareRisk: 'Flare-Up Early Warning Score',
    },
    inhaler: {
      title: 'Inhaler, Technique & Peak Flow',
      subtitle: 'Track rescue/controller doses, follow guided spacer timing, and log Peak Flow (PEF) zones.',
      coachTitle: 'Guided Inhaler Technique Coach',
      coachIdle: 'Most patients miss up to 50% of medication due to rushing puffs. Follow the timed 5-step voice guide.',
      startGuide: 'Start Guide',
      stopGuide: 'Stop Coach',
      voiceOn: 'Voice On',
      voiceOff: 'Voice Off',
      steps: [
        {
          label: 'Shake inhaler firmly',
          detail: 'Hold upright and shake 4–5 times.',
          spoken: 'Step 1. Shake your inhaler firmly four to five times.',
          seconds: 5,
        },
        {
          label: 'Exhale gently & fully',
          detail: 'Breathe out away from the mouthpiece.',
          spoken: 'Step 2. Breathe out gently and completely away from the inhaler.',
          seconds: 4,
        },
        {
          label: 'Press & inhale slowly',
          detail: 'Seal lips and take one slow, deep breath.',
          spoken: 'Step 3. Seal your lips, press once, and inhale slowly and deeply.',
          seconds: 4,
        },
        {
          label: 'Hold your breath',
          detail: 'Keep medicine deep in your airways.',
          spoken: 'Step 4. Hold your breath for ten seconds so the medicine settles.',
          seconds: 10,
        },
        {
          label: 'Rest before puff #2',
          detail: 'Wait 1 minute if a second puff is prescribed.',
          spoken: 'Well done. Wait one minute before taking a second puff if prescribed.',
          seconds: 60,
        },
      ],
    },
    scg: {
      title: 'SCG + GCG Cardio-Wave Scan',
      subtitle: 'Chest-placed accelerometer + gyroscope measures heartbeats, HRV cycles & breathing — zero camera',
      placePrompt: 'Lie flat and place your phone screen-up on your chest',
      voiceCountdown: 'Lie flat and place your phone screen up on the center of your chest.',
      voiceStarted: 'Recording started. Stay still and breathe gently.',
      voiceComplete: 'Scan complete. You can pick up your phone and review your results.',
      voiceOn: 'Voice On',
      voiceOff: 'Voice Off',
      modeScg: 'Chest SCG',
      modeFinger: 'Finger Pulse (Flash)',
      fingerSubtitle: 'Press your fingertip gently over the rear camera & flash for a quick sitting pulse + HRV reading',
      fingerPlace: 'Gently cover the rear camera and flashlight with your fingertip. Keep still.',
      fingerVoiceStart: 'Gently cover the rear camera and flashlight with your fingertip and stay still.',
      fingerVoiceComplete: 'Finger pulse scan complete. You can remove your finger and review your results.',
    },
  },
  hi: {
    appTagline: 'श्वसन मॉनिटर',
    privacyTitle: 'ऑन-डिवाइस गोपनीयता',
    privacyNote: 'ऑडियो और चेस्ट सेंसर डेटा केवल आपके ब्राउज़र में रहता है। कोई डेटा अपलोड नहीं होता।',
    nav: {
      summary: 'सारांश',
      tracker: 'लाइव खांसी',
      vitals: 'SCG स्कैन',
      inhaler: 'दवा लॉग',
      report: 'डॉक्टर रिपोर्ट',
    },
    navShort: {
      summary: 'सारांश',
      tracker: 'खांसी',
      vitals: 'SCG',
      inhaler: 'दवा',
      report: 'रिपोर्ट',
    },
    greeting: 'नमस्ते',
    startLiveTracking: 'लाइव ट्रैकिंग शुरू करें',
    clearData: 'डेटा साफ़ करें',
    callEmergency: 'आपातकालीन कॉल करें',
    zones: {
      green: {
        label: 'ग्रीन ज़ोन · नियंत्रण में',
        headline: 'आपकी सांस और लक्षण अभी सुरक्षित स्तर पर हैं।',
        steps: [
          'डॉक्टर की सलाह के अनुसार नियमित कंट्रोलर इनहेलर जारी रखें।',
          'बाहर व्यायाम करने से पहले 48 घंटे का AQI पूर्वानुमान देखें।',
          'सप्ताह में एक बार चेक-इन और SCG / पीक फ़्लो दर्ज करें।',
        ],
      },
      yellow: {
        label: 'येलो ज़ोन · सावधानी',
        headline: 'बढ़ते लक्षणों का शुरुआती संकेत — निगरानी बढ़ाएं और धूल/धुएं से बचें।',
        steps: [
          'आज अपना रेस्क्यू इनहेलर हर समय अपने पास रखें।',
          'PM2.5 अधिक होने पर घर के अंदर रहें और खिड़कियां बंद रखें।',
          'आज रात पीक फ़्लो, खांसी की संख्या और नींद पर नज़र रखें।',
          'यदि रेस्क्यू इनहेलर सप्ताह में 2 बार से अधिक लगे तो डॉक्टर से बात करें।',
        ],
      },
      red: {
        label: 'रेड ज़ोन · तुरंत ध्यान दें',
        headline: 'गंभीर फ्लेयर-अप का ख़तरा — तुरंत अपने एक्शन प्लान पर चलें।',
        steps: [
          'डॉक्टर द्वारा दी गई रेस्क्यू (तुरंत राहत) दवा तुरंत लें।',
          'सीधे बैठें, धीरे-धीरे सांस लें और धूल/धुएं से दूर हटें।',
          'यदि सांस में तुरंत सुधार न हो तो डॉक्टर या आपातकालीन सेवा से संपर्क करें।',
          'अपनी डॉक्टर रिपोर्ट / FHIR फ़ाइल तुरंत साझा करें।',
        ],
      },
    },
    cards: {
      todayCoughs: 'आज की खांसी',
      weekAvg: '7-दिन औसत / दिन',
      nocturnalShare: 'रात की खांसी',
      longestLull: 'सबसे लंबा आराम',
      liveAqi: 'लाइव वायु गुणवत्ता',
      flareRisk: 'फ्लेयर-अप जोखिम स्कोर',
    },
    inhaler: {
      title: 'इनहेलर, तकनीक और पीक फ़्लो',
      subtitle: 'रेस्क्यू/कंट्रोलर डोज़ लॉग करें, वॉइस गाइड के साथ सही तकनीक अपनाएं और पीक फ़्लो (PEF) दर्ज करें।',
      coachTitle: 'गाइडेड इनहेलर तकनीक कोच',
      coachIdle: 'जल्दबाज़ी में लेने से लगभग आधी दवा फेफड़ों तक नहीं पहुँचती। 5-चरणों वाला वॉइस गाइड फॉलो करें।',
      startGuide: 'गाइड शुरू करें',
      stopGuide: 'गाइड रोकें',
      voiceOn: 'आवाज़ चालू',
      voiceOff: 'आवाज़ बंद',
      steps: [
        {
          label: 'इनहेलर को हिलाएं',
          detail: 'सीधा पकड़कर 4–5 बार अच्छी तरह हिलाएं।',
          spoken: 'पहला कदम। इनहेलर को चार से पांच बार अच्छी तरह हिलाएं।',
          seconds: 5,
        },
        {
          label: 'सांस पूरी बाहर छोड़ें',
          detail: 'माउथपीस से दूर धीरे-धीरे पूरी सांस छोड़ें।',
          spoken: 'दूसरा कदम। इनहेलर से दूर धीरे-धीरे पूरी सांस बाहर छोड़ें।',
          seconds: 4,
        },
        {
          label: 'दबाएं और धीरे सांस लें',
          detail: 'होंठ बंद करके एक गहरी, धीमी सांस अंदर लें।',
          spoken: 'तीसरा कदम। होंठ बंद करें, एक बार दबाएं और धीरे-धीरे गहरी सांस लें।',
          seconds: 4,
        },
        {
          label: 'सांस 10 सेकंड रोकें',
          detail: 'दवा को फेफड़ों में अच्छी तरह बैठने दें।',
          spoken: 'चौथा कदम। दस सेकंड तक सांस रोककर रखें।',
          seconds: 10,
        },
        {
          label: 'दूसरे पफ से पहले रुकें',
          detail: 'यदि दूसरा पफ लेना हो तो 1 मिनट प्रतीक्षा करें।',
          spoken: 'बहुत बढ़िया। यदि दूसरा पफ निर्धारित है तो एक मिनट प्रतीक्षा करें।',
          seconds: 60,
        },
      ],
    },
    scg: {
      title: 'SCG + GCG कार्डियो-वेव स्कैन',
      subtitle: 'सीने पर रखा फ़ोन का एक्सेलेरोमीटर व जाइरोस्कोप दिल की धड़कन, HRV और सांस मापता है — बिना कैमरा',
      placePrompt: 'सीधे लेट जाएं और फ़ोन स्क्रीन ऊपर करके सीने पर रखें',
      voiceCountdown: 'सीधे लेट जाएं और फ़ोन को स्क्रीन ऊपर करके अपने सीने के बीच में रखें।',
      voiceStarted: 'रिकॉर्डिंग शुरू हो गई है। शांत लेटे रहें और धीरे सांस लें।',
      voiceComplete: 'स्कैन पूरा हो गया है। अब आप फ़ोन उठाकर रिपोर्ट देख सकते हैं।',
      voiceOn: 'आवाज़ चालू',
      voiceOff: 'आवाज़ बंद',
      modeScg: 'चेस्ट SCG',
      modeFinger: 'फ़िंगर पल्स (फ़्लैश)',
      fingerSubtitle: 'बैठे-बैठे तेज़ नब्ज़ (BPM) और HRV के लिए उंगली को पीछे के कैमरे और फ़्लैशलाइट पर हल्के से रखें',
      fingerPlace: 'अपनी उंगली को पीछे के कैमरे और फ़्लैशलाइट पर हल्के से रखें और स्थिर रहें।',
      fingerVoiceStart: 'अपनी उंगली को पीछे के कैमरे और फ़्लैशलाइट पर हल्के से रखें और स्थिर रहें।',
      fingerVoiceComplete: 'फ़िंगर पल्स स्कैन पूरा हुआ। अब आप उंगली हटाकर परिणाम देख सकते हैं।',
    },
  },
};
