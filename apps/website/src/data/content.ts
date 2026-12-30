/**
 * Static website content in Hindi and English. Timings, phones and fees that
 * staff can change live in the API and are fetched at runtime; the values
 * here are only the first paint / no-JavaScript fallback.
 */
export type Lang = "hi" | "en";
export type T = { hi: string; en: string };
export const t = (v: T, lang: Lang) => v[lang];

export const CLINIC = {
  name: { hi: "डीएसपी न्यूरो सेंटर", en: "DSP Neuro Center" },
  address: {
    hi: "न्यू आई.टी.आई. रोड, सुशीला तिवारी व नीलकंठ हॉस्पिटल के पास, हल्द्वानी (नैनीताल), उत्तराखंड 263139",
    en: "New I.T.I. Road, near Sushila Tiwari & Neelkanth Hospital, Haldwani (Nainital), Uttarakhand 263139",
  },
  appointmentPhone: "917055595111",
  mapsUrl: "https://maps.app.goo.gl/i3fWmV52eXT7Po3m8",
  mapsEmbed: "https://www.google.com/maps?q=DSP+Neuro+Center,+New+ITI+Rd,+Haldwani,+Uttarakhand+263139&output=embed",
  plusCode: "6G48+GP Haldwani",
  rating: 4.4,
  reviews: 8,
  timings: [
    { days: { hi: "सोमवार – शनिवार", en: "Monday – Saturday" }, hours: { hi: "सुबह 10 – दोपहर 2 · शाम 4 – 6", en: "10 am – 2 pm · 4 pm – 6 pm" } },
    { days: { hi: "रविवार", en: "Sunday" }, hours: { hi: "बंद", en: "Closed" } },
  ],
};

export const tel = (n: string) => `tel:+${n}`;
export const prettyPhone = (n: string) => `+91 ${n.slice(2, 7)} ${n.slice(7)}`;

export type ServiceContent = {
  slug: string;
  bookSlug: string | null; // API service slug used for booking, null = not bookable online
  photo: string;
  index: string;
  name: T;
  short: T;
  intro: T;
  forWhom: T[];
  steps: T[];
  duration: T;
};

export const SERVICES: ServiceContent[] = [
  {
    slug: "consultation",
    bookSlug: "consultation",
    photo: "doctor-desk",
    index: "01",
    name: { hi: "न्यूरोसर्जन परामर्श (OPD)", en: "Neurosurgeon consultation (OPD)" },
    short: { hi: "दिमाग़, रीढ़ और नसों की हर तकलीफ़ की पहली जाँच यहीं से।", en: "The first step for any brain, spine or nerve problem." },
    intro: {
      hi: "डॉ. दीपक सिंह पँवार आपकी तकलीफ़ सुनते हैं, जाँच करते हैं और पुरानी रिपोर्ट देखकर बताते हैं कि दवा, फ़िज़ियोथेरेपी, जाँच या ऑपरेशन में से क्या ज़रूरी है।",
      en: "Dr. Deepak Singh Panwar listens to your history, examines you, reads your earlier reports and tells you whether you need medicine, physiotherapy, a test or surgery.",
    },
    forWhom: [
      { hi: "सिर दर्द, माइग्रेन, चक्कर", en: "Headache, migraine, dizziness" },
      { hi: "कमर, गर्दन या पैरों में जाता दर्द", en: "Back, neck or radiating leg pain" },
      { hi: "मिर्गी, बेहोशी, लकवा", en: "Fits, fainting, paralysis" },
      { hi: "सिर या रीढ़ की चोट", en: "Head or spine injury" },
    ],
    steps: [
      { hi: "ऑनलाइन टोकन बुक करें या क्लिनिक पर कॉल करें", en: "Book a token online or call the clinic" },
      { hi: "रिसेप्शन पर नाम बताएँ, BP और वज़न लिया जाएगा", en: "Check in at reception; BP and weight are recorded" },
      { hi: "टोकन के क्रम से डॉक्टर से मिलें", en: "See the doctor in token order" },
      { hi: "ज़रूरत हो तो जाँच उसी दिन यहीं करवा लें", en: "Get any advised test done here the same day" },
    ],
    duration: { hi: "लगभग 15 मिनट", en: "About 15 minutes" },
  },
  {
    slug: "digital-xray",
    bookSlug: "digital-xray",
    photo: "xray",
    index: "02",
    name: { hi: "डिजिटल एक्स-रे", en: "Digital X-ray" },
    short: { hi: "रीढ़, सिर और जोड़ों का साफ़ डिजिटल एक्स-रे, रिपोर्ट उसी दिन।", en: "Clear digital X-rays of spine, skull and joints, read the same day." },
    intro: {
      hi: "क्लिनिक में ही डिजिटल एक्स-रे मशीन है। फ़िल्म का इंतज़ार नहीं, तस्वीर सीधे कंप्यूटर पर आती है और डॉक्टर तुरंत देख लेते हैं।",
      en: "The X-ray unit is inside the clinic. Images go straight to the computer, so the doctor reviews them in minutes instead of waiting for film.",
    },
    forWhom: [
      { hi: "कमर और गर्दन दर्द", en: "Back and neck pain" },
      { hi: "चोट के बाद हड्डी की जाँच", en: "Checking bones after an injury" },
      { hi: "ऑपरेशन से पहले और बाद", en: "Before and after spine surgery" },
    ],
    steps: [
      { hi: "डॉक्टर का पर्चा साथ लाएँ", en: "Bring the doctor's prescription" },
      { hi: "धातु की चीज़ें उतारें", en: "Remove metal items" },
      { hi: "कुछ मिनट में एक्स-रे पूरा", en: "The X-ray takes a few minutes" },
    ],
    duration: { hi: "10 मिनट", en: "10 minutes" },
  },
  {
    slug: "ncv-emg",
    bookSlug: "ncv-emg",
    photo: "ncv",
    index: "03",
    name: { hi: "NCV / EMG नस की जाँच", en: "NCV / EMG nerve test" },
    short: { hi: "सुन्नपन, झनझनाहट और कमज़ोरी की असली वजह पकड़ने वाला टेस्ट।", en: "Finds the cause of numbness, tingling and weakness." },
    intro: {
      hi: "NCV बताता है कि नसें संदेश कितनी तेज़ी से ले जा रही हैं, और EMG मांसपेशियों की ताक़त मापता है। इससे पता चलता है कि नस कहाँ दब रही है या कमज़ोर हुई है।",
      en: "NCV measures how fast nerves carry signals and EMG records muscle activity. Together they show where a nerve is compressed or damaged.",
    },
    forWhom: [
      { hi: "हाथ-पैरों में सुन्नपन या झनझनाहट", en: "Numbness or tingling in hands and feet" },
      { hi: "साइटिका और नस दबना", en: "Sciatica and pinched nerves" },
      { hi: "शुगर से नसों की कमज़ोरी", en: "Diabetic nerve damage" },
    ],
    steps: [
      { hi: "नहाकर आएँ, हाथ-पैरों पर तेल-क्रीम न लगाएँ", en: "Bathe; no oil or cream on arms and legs" },
      { hi: "ढीले कपड़े पहनें", en: "Wear loose clothes" },
      { hi: "हल्के करंट जैसे झटके महसूस होंगे, जो सुरक्षित हैं", en: "You will feel small, safe electrical pulses" },
    ],
    duration: { hi: "30 – 45 मिनट", en: "30–45 minutes" },
  },
  {
    slug: "eeg",
    bookSlug: "eeg",
    photo: "ncv",
    index: "04",
    name: { hi: "EEG दिमाग़ की जाँच", en: "EEG brain wave test" },
    short: { hi: "मिर्गी और बेहोशी में दिमाग़ की तरंगें रिकॉर्ड करने वाला दर्द-रहित टेस्ट।", en: "A painless recording of brain waves for fits and blackouts." },
    intro: {
      hi: "सिर पर छोटे सेंसर लगाकर दिमाग़ की विद्युत गतिविधि रिकॉर्ड की जाती है। इसमें कोई सुई या दर्द नहीं होता।",
      en: "Small sensors on the scalp record the brain's electrical activity. There are no needles and nothing hurts.",
    },
    forWhom: [
      { hi: "मिर्गी के दौरे", en: "Seizures (mirgi)" },
      { hi: "अचानक बेहोशी", en: "Sudden fainting" },
      { hi: "बच्चों में झटके या घूरना", en: "Jerks or staring spells in children" },
    ],
    steps: [
      { hi: "एक रात पहले बाल धोएँ, तेल न लगाएँ", en: "Wash hair the night before, no oil" },
      { hi: "खाना खाकर आएँ, दवाइयाँ चालू रखें", en: "Eat normally and keep taking medicines" },
      { hi: "आराम से लेटकर टेस्ट", en: "You lie down and relax during the test" },
    ],
    duration: { hi: "30 – 45 मिनट", en: "30–45 minutes" },
  },
  {
    slug: "physiotherapy",
    bookSlug: "physiotherapy",
    photo: "physio",
    index: "05",
    name: { hi: "फ़िज़ियोथेरेपी", en: "Physiotherapy" },
    short: { hi: "कमर-गर्दन दर्द, साइटिका और लकवे के बाद चलने-फिरने में वापसी।", en: "Recovery from back pain, sciatica, paralysis and surgery." },
    intro: {
      hi: "डॉक्टर की सलाह के अनुसार ट्रैक्शन, IFT, गर्म सिकाई और व्यायाम। अलग कमरे में प्रशिक्षित फ़िज़ियोथेरेपिस्ट हर सेशन करवाते हैं।",
      en: "Traction, IFT, heat therapy and exercise as advised by the doctor, given by a trained physiotherapist in a dedicated room.",
    },
    forWhom: [
      { hi: "स्लिप डिस्क और साइटिका", en: "Slipped disc and sciatica" },
      { hi: "सर्वाइकल (गर्दन) दर्द", en: "Cervical (neck) pain" },
      { hi: "लकवे और ऑपरेशन के बाद रिकवरी", en: "Recovery after stroke or surgery" },
    ],
    steps: [
      { hi: "पहले दिन जाँच और प्लान", en: "Assessment and plan on day one" },
      { hi: "रोज़ या एक दिन छोड़कर सेशन", en: "Daily or alternate-day sessions" },
      { hi: "घर के लिए व्यायाम सिखाए जाते हैं", en: "Exercises to continue at home" },
    ],
    duration: { hi: "हर सेशन 30 मिनट", en: "30 minutes per session" },
  },
  {
    slug: "surgery",
    bookSlug: "consultation",
    photo: "team",
    index: "06",
    name: { hi: "दिमाग़ और रीढ़ की सर्जरी", en: "Brain and spine surgery" },
    short: { hi: "माइक्रोस्कोप से नसों के जटिल ऑपरेशन और छोटे छेद से रीढ़ का ऑपरेशन।", en: "Microscope neurosurgery and minimally invasive spine surgery." },
    intro: {
      hi: "ब्रेन ट्यूमर, ब्रेन हेमरेज, हाइड्रोसिफ़लस, स्लिप डिस्क और रीढ़ की चोट के ऑपरेशन। पहले OPD में जाँच होती है, फिर डॉक्टर ऑपरेशन का पूरा प्लान और अस्पताल बताते हैं।",
      en: "Surgery for brain tumours, brain haemorrhage, hydrocephalus, slipped disc and spine injuries. It starts with an OPD consultation, after which the doctor explains the plan and the hospital.",
    },
    forWhom: [
      { hi: "ब्रेन ट्यूमर", en: "Brain tumour" },
      { hi: "रीढ़ की हड्डी का छोटे छेद से ऑपरेशन", en: "Keyhole spine surgery" },
      { hi: "सिर और रीढ़ की गंभीर चोट", en: "Serious head and spine injury" },
    ],
    steps: [
      { hi: "OPD परामर्श बुक करें", en: "Book an OPD consultation" },
      { hi: "MRI/CT रिपोर्ट साथ लाएँ", en: "Bring your MRI/CT reports" },
      { hi: "डॉक्टर ऑपरेशन और भर्ती की जानकारी देंगे", en: "The doctor explains surgery and admission" },
    ],
    duration: { hi: "पहले OPD परामर्श", en: "Starts with an OPD visit" },
  },
  {
    slug: "day-care",
    bookSlug: null,
    photo: "daycare",
    index: "07",
    name: { hi: "डे-केयर और निगरानी", en: "Day-care and observation" },
    short: { hi: "ड्रिप, इंजेक्शन और कुछ घंटों की निगरानी, मॉनिटर वाले बेड पर।", en: "Drips, injections and short observation on monitored beds." },
    intro: {
      hi: "डॉक्टर की सलाह पर इंजेक्शन, IV ड्रिप या कुछ घंटे निगरानी की ज़रूरत हो तो क्लिनिक में मॉनिटर वाले बेड उपलब्ध हैं।",
      en: "When the doctor advises an injection, IV drip or a few hours of observation, monitored beds are available inside the clinic.",
    },
    forWhom: [
      { hi: "तेज़ दर्द में इंजेक्शन", en: "Injections for severe pain" },
      { hi: "ड्रिप", en: "IV drips" },
      { hi: "कुछ घंटों की निगरानी", en: "A few hours of observation" },
    ],
    steps: [{ hi: "डॉक्टर की सलाह पर ही", en: "Only on the doctor's advice" }],
    duration: { hi: "ज़रूरत के अनुसार", en: "As needed" },
  },
];

export type Condition = {
  slug: string;
  name: T;
  also: T;
  summary: T;
  symptoms: T[];
  urgent: T;
  tests: string[]; // service slugs
};

export const CONDITIONS: Condition[] = [
  {
    slug: "headache-migraine",
    name: { hi: "सिर दर्द और माइग्रेन", en: "Headache and migraine" },
    also: { hi: "चेहरे का दर्द भी", en: "including facial pain" },
    summary: {
      hi: "बार-बार होने वाला सिर दर्द, आधे सिर का दर्द (माइग्रेन) या चेहरे की नस का दर्द। ज़्यादातर दवा और दिनचर्या बदलने से काबू में आ जाता है।",
      en: "Recurring headache, one-sided migraine or facial nerve pain. Most cases settle with the right medicine and routine changes.",
    },
    symptoms: [
      { hi: "आधे सिर में धड़कता दर्द", en: "Throbbing pain on one side" },
      { hi: "रोशनी या आवाज़ से परेशानी", en: "Sensitivity to light or sound" },
      { hi: "उल्टी या जी मिचलाना", en: "Nausea or vomiting" },
      { hi: "चेहरे पर बिजली जैसा दर्द", en: "Electric pain in the face" },
    ],
    urgent: { hi: "अचानक ज़िंदगी का सबसे तेज़ सिर दर्द, बेहोशी या बोलने में दिक़्क़त हो तो तुरंत इमरजेंसी जाएँ।", en: "A sudden worst-ever headache, fainting or trouble speaking needs emergency care immediately." },
    tests: ["consultation"],
  },
  {
    slug: "back-pain-sciatica",
    name: { hi: "कमर दर्द और साइटिका", en: "Back pain and sciatica" },
    also: { hi: "स्लिप डिस्क", en: "slipped disc" },
    summary: {
      hi: "कमर से पैर तक जाता दर्द अक्सर डिस्क के नस पर दबाव से होता है। दवा और फ़िज़ियोथेरेपी से ज़्यादातर मरीज़ ठीक होते हैं; कुछ में छोटे छेद से ऑपरेशन किया जाता है।",
      en: "Pain running from the back into the leg usually comes from a disc pressing a nerve. Most patients improve with medicine and physiotherapy; a few need keyhole surgery.",
    },
    symptoms: [
      { hi: "कमर से पैर तक दर्द", en: "Pain from back down the leg" },
      { hi: "पैर में सुन्नपन", en: "Numbness in the leg" },
      { hi: "झुकने या बैठने पर दर्द बढ़ना", en: "Worse on bending or sitting" },
    ],
    urgent: { hi: "पेशाब-शौच पर नियंत्रण न रहे या दोनों पैर कमज़ोर हों तो उसी दिन दिखाएँ।", en: "Loss of bladder or bowel control, or weakness in both legs, needs same-day care." },
    tests: ["consultation", "digital-xray", "ncv-emg", "physiotherapy"],
  },
  {
    slug: "neck-pain-cervical",
    name: { hi: "गर्दन दर्द (सर्वाइकल)", en: "Neck pain (cervical)" },
    also: { hi: "हाथों में झनझनाहट", en: "tingling in the arms" },
    summary: {
      hi: "गर्दन की हड्डियों और डिस्क के घिसने से दर्द, कंधे और हाथ तक झनझनाहट। मोबाइल-लैपटॉप पर झुककर काम करने वालों में आम।",
      en: "Wear of the neck bones and discs causing pain that spreads to shoulders and arms. Common in people who work bent over phones and laptops.",
    },
    symptoms: [
      { hi: "गर्दन में अकड़न", en: "Neck stiffness" },
      { hi: "कंधे और हाथ में दर्द", en: "Pain in shoulder and arm" },
      { hi: "उँगलियों में झनझनाहट", en: "Tingling fingers" },
    ],
    urgent: { hi: "हाथ-पैर में अचानक कमज़ोरी या चलने में लड़खड़ाहट हो तो तुरंत दिखाएँ।", en: "Sudden weakness in arms or legs or an unsteady walk needs urgent review." },
    tests: ["consultation", "digital-xray", "physiotherapy"],
  },
  {
    slug: "epilepsy-fainting",
    name: { hi: "मिर्गी के दौरे और बेहोशी", en: "Seizures and fainting" },
    also: { hi: "झटके आना", en: "fits" },
    summary: {
      hi: "दौरे दिमाग़ में अचानक विद्युत गतिविधि से आते हैं। सही जाँच और नियमित दवा से ज़्यादातर मरीज़ सामान्य जीवन जीते हैं।",
      en: "Seizures come from sudden electrical bursts in the brain. With the right tests and regular medicine most people live normal lives.",
    },
    symptoms: [
      { hi: "शरीर में झटके", en: "Jerking of the body" },
      { hi: "कुछ पल के लिए होश खोना", en: "Brief loss of awareness" },
      { hi: "मुँह से झाग, जीभ कटना", en: "Frothing or tongue bite" },
    ],
    urgent: { hi: "दौरा 5 मिनट से ज़्यादा चले या बार-बार आए तो तुरंत अस्पताल जाएँ।", en: "A seizure lasting over 5 minutes, or repeated seizures, needs a hospital immediately." },
    tests: ["consultation", "eeg"],
  },
  {
    slug: "stroke-paralysis",
    name: { hi: "लकवा और स्ट्रोक", en: "Stroke and paralysis" },
    also: { hi: "ब्रेन हेमरेज", en: "brain haemorrhage" },
    summary: {
      hi: "दिमाग़ की नस बंद होने या फटने से शरीर के एक हिस्से में कमज़ोरी। शुरुआती घंटों का इलाज सबसे ज़रूरी है, उसके बाद दवा और फ़िज़ियोथेरेपी से रिकवरी।",
      en: "A blocked or burst blood vessel in the brain causes weakness on one side. Treatment in the first hours matters most; recovery continues with medicine and physiotherapy.",
    },
    symptoms: [
      { hi: "चेहरा टेढ़ा होना", en: "Face drooping" },
      { hi: "एक हाथ या पैर में कमज़ोरी", en: "Weakness in one arm or leg" },
      { hi: "बोलने में दिक़्क़त", en: "Slurred speech" },
    ],
    urgent: { hi: "ये लक्षण अचानक हों तो एक मिनट भी न रुकें, सीधे इमरजेंसी जाएँ।", en: "If these start suddenly, go to an emergency department straight away." },
    tests: ["consultation", "physiotherapy"],
  },
  {
    slug: "neuropathy-numbness",
    name: { hi: "सुन्नपन और नसों का दर्द", en: "Numbness and nerve pain" },
    also: { hi: "झनझनाहट", en: "tingling" },
    summary: {
      hi: "हाथ-पैरों में जलन, सुई चुभने जैसा एहसास या सुन्नपन। शुगर, विटामिन की कमी या नस दबने से होता है।",
      en: "Burning, pins-and-needles or numbness in hands and feet, often from diabetes, vitamin deficiency or a pinched nerve.",
    },
    symptoms: [
      { hi: "पैरों में जलन", en: "Burning feet" },
      { hi: "हाथ सुन्न होकर रात में नींद खुलना", en: "Hands going numb at night" },
      { hi: "चीज़ें हाथ से छूटना", en: "Dropping things" },
    ],
    urgent: { hi: "कमज़ोरी तेज़ी से बढ़े तो जल्द दिखाएँ।", en: "See a doctor soon if weakness is getting worse quickly." },
    tests: ["consultation", "ncv-emg"],
  },
  {
    slug: "vertigo",
    name: { hi: "चक्कर आना", en: "Dizziness and vertigo" },
    also: { hi: "संतुलन बिगड़ना", en: "loss of balance" },
    summary: {
      hi: "सिर घूमना या संतुलन बिगड़ना कान की नस, ब्लड प्रेशर या गर्दन की वजह से हो सकता है। सही वजह पहचानकर इलाज होता है।",
      en: "Spinning or unsteadiness can come from the inner ear, blood pressure or the neck. Treatment depends on finding the cause.",
    },
    symptoms: [
      { hi: "सिर घूमना", en: "Room spinning" },
      { hi: "चलते हुए लड़खड़ाना", en: "Unsteady walking" },
      { hi: "उल्टी जैसा लगना", en: "Nausea" },
    ],
    urgent: { hi: "चक्कर के साथ बोलने या देखने में दिक़्क़त हो तो तुरंत दिखाएँ।", en: "Dizziness with trouble speaking or seeing needs urgent care." },
    tests: ["consultation"],
  },
  {
    slug: "head-spine-injury",
    name: { hi: "सिर और रीढ़ की चोट", en: "Head and spine injury" },
    also: { hi: "दुर्घटना के बाद", en: "after accidents" },
    summary: {
      hi: "सड़क दुर्घटना या गिरने के बाद सिर या रीढ़ की चोट की जाँच। हल्की चोट भी कभी-कभी बाद में लक्षण देती है।",
      en: "Assessment after road accidents or falls. Even a mild knock can sometimes cause symptoms later.",
    },
    symptoms: [
      { hi: "लगातार सिर दर्द या उल्टी", en: "Persistent headache or vomiting" },
      { hi: "गर्दन या कमर में तेज़ दर्द", en: "Severe neck or back pain" },
      { hi: "हाथ-पैर में झनझनाहट", en: "Tingling in limbs" },
    ],
    urgent: { hi: "बेहोशी, बार-बार उल्टी या हाथ-पैर न हिलें तो सीधे इमरजेंसी जाएँ।", en: "Unconsciousness, repeated vomiting or inability to move limbs needs emergency care." },
    tests: ["consultation", "digital-xray"],
  },
  {
    slug: "brain-tumour",
    name: { hi: "ब्रेन ट्यूमर", en: "Brain tumour" },
    also: { hi: "रीढ़ का ट्यूमर", en: "spinal tumour" },
    summary: {
      hi: "दिमाग़ या रीढ़ में गाँठ। MRI से पहचान होती है और माइक्रोस्कोप से ऑपरेशन किया जाता है। हर ट्यूमर कैंसर नहीं होता।",
      en: "A growth in the brain or spine, found on MRI and treated with microscope surgery. Not every tumour is cancer.",
    },
    symptoms: [
      { hi: "सुबह बढ़ने वाला सिर दर्द", en: "Headache worse in the morning" },
      { hi: "नए दौरे", en: "New seizures" },
      { hi: "देखने या बोलने में बदलाव", en: "Changes in vision or speech" },
    ],
    urgent: { hi: "लक्षण तेज़ी से बढ़ें तो जल्द से जल्द दिखाएँ।", en: "See the doctor quickly if symptoms are worsening." },
    tests: ["consultation"],
  },
  {
    slug: "hydrocephalus",
    name: { hi: "हाइड्रोसिफ़लस", en: "Hydrocephalus" },
    also: { hi: "सिर में पानी भरना", en: "fluid in the brain" },
    summary: {
      hi: "दिमाग़ में पानी (CSF) जमा होने से दबाव। बच्चों और बुज़ुर्गों दोनों में हो सकता है और ऑपरेशन से इलाज होता है।",
      en: "Build-up of fluid (CSF) causing pressure in the brain. It occurs in children and older adults and is treated with surgery.",
    },
    symptoms: [
      { hi: "बच्चों में सिर का बढ़ना", en: "Enlarging head in infants" },
      { hi: "बुज़ुर्गों में चलने में दिक़्क़त और भूलना", en: "Walking trouble and memory loss in the elderly" },
      { hi: "सिर दर्द और उल्टी", en: "Headache and vomiting" },
    ],
    urgent: { hi: "बच्चा सुस्त हो या बार-बार उल्टी करे तो तुरंत दिखाएँ।", en: "A drowsy child or repeated vomiting needs immediate care." },
    tests: ["consultation"],
  },
  {
    slug: "brain-fever",
    name: { hi: "दिमाग़ी बुखार", en: "Brain fever" },
    also: { hi: "मेनिनजाइटिस, एन्सेफ़ेलाइटिस", en: "meningitis, encephalitis" },
    summary: {
      hi: "दिमाग़ या उसकी झिल्ली में संक्रमण। यह गंभीर बीमारी है जिसमें जल्द इलाज ज़रूरी है।",
      en: "Infection of the brain or its lining. It is serious and needs early treatment.",
    },
    symptoms: [
      { hi: "तेज़ बुखार के साथ सिर दर्द", en: "High fever with headache" },
      { hi: "गर्दन में अकड़न", en: "Stiff neck" },
      { hi: "बेहोशी या दौरे", en: "Confusion or seizures" },
    ],
    urgent: { hi: "ये लक्षण हों तो तुरंत अस्पताल जाएँ।", en: "Go to a hospital immediately with these symptoms." },
    tests: ["consultation", "eeg"],
  },
];

export const FAQS: { q: T; a: T }[] = [
  {
    q: { hi: "क्या टोकन के बिना भी दिखा सकते हैं?", en: "Can I come without a booking?" },
    a: {
      hi: "हाँ। बिना बुकिंग आने वालों को रिसेप्शन पर टोकन मिलता है, लेकिन ऑनलाइन बुक करने से आपका समय पहले से तय रहता है और इंतज़ार कम होता है।",
      en: "Yes. Walk-in patients get a token at reception, but booking online fixes your time in advance and cuts the wait.",
    },
  },
  {
    q: { hi: "बुकिंग कन्फर्म कैसे होगी?", en: "How is my booking confirmed?" },
    a: {
      hi: "बुकिंग के बाद “WhatsApp पर कन्फर्म करें” बटन दबाएँ और पहले से लिखा मैसेज भेज दें। तुरंत कन्फर्मेशन और टोकन WhatsApp पर आ जाएगा। WhatsApp नहीं है तो क्लिनिक से कॉल आएगा।",
      en: "After booking, tap “Confirm on WhatsApp” and send the pre-filled message. Your confirmation and token arrive on WhatsApp right away. Without WhatsApp, the clinic will call you.",
    },
  },
  {
    q: { hi: "साथ में क्या लाना है?", en: "What should I bring?" },
    a: {
      hi: "पुराने सभी पर्चे, MRI/CT की फ़िल्म और रिपोर्ट, और जो दवाइयाँ अभी चल रही हैं उनकी सूची या पत्ते।",
      en: "All old prescriptions, MRI/CT films and reports, and a list or strips of the medicines you take now.",
    },
  },
  {
    q: { hi: "क्या जाँच उसी दिन हो जाती है?", en: "Can tests be done the same day?" },
    a: {
      hi: "डिजिटल एक्स-रे, NCV/EMG और EEG क्लिनिक में ही होते हैं। डॉक्टर के लिखने पर ज़्यादातर जाँच उसी दिन हो जाती है।",
      en: "Digital X-ray, NCV/EMG and EEG are done inside the clinic, so most advised tests happen the same day.",
    },
  },
  {
    q: { hi: "बुकिंग रद्द या बदलनी हो तो?", en: "How do I cancel or change a booking?" },
    a: {
      hi: "बुकिंग के बाद मिले लिंक से आप ख़ुद समय बदल या रद्द कर सकते हैं, या क्लिनिक पर कॉल करें।",
      en: "Use the link you receive after booking to change or cancel it yourself, or call the clinic.",
    },
  },
  {
    q: { hi: "क्लिनिक कहाँ है?", en: "Where is the clinic?" },
    a: {
      hi: "न्यू आई.टी.आई. रोड, हल्द्वानी में, सुशीला तिवारी और नीलकंठ हॉस्पिटल के पास।",
      en: "On New I.T.I. Road, Haldwani, near Sushila Tiwari and Neelkanth Hospital.",
    },
  },
];

/** One degree or diploma, shown as a card in the "Degrees & registration" section. */
export type Qualification = {
  abbr: string;
  full: T;
  /** Short, generic explanation for patients of what the degree is. */
  about: T;
  /** Only when we have it from the certificate or the doctor's card. */
  institution?: T;
  /** Level of the degree (generic), shown as a small tag. */
  level?: T;
};

export type Doctor = {
  slug: string;
  name: T;
  degrees: string;
  role: T;
  /** Main registration line, printed as given on the certificate / card. */
  reg: string;
  /** Who issued the registration, for the "you can check this" line. */
  regBody: T;
  /** Extra registration numbers as printed (e.g. on the visiting card). */
  regExtra: string[];
  /** 4:5 portrait: public/<photo>-<w>.webp for each of photoSizes; a 96px square avatar is <photo>-96.webp. */
  photo: string;
  photoSizes: [number, number];
  /** CSS object-position that keeps the face in frame. */
  focus: string;
  /** API service slug for the "book" link. */
  bookSlug: string;
  quals: Qualification[];
  past: T[];
  recognition: T[];
};

export const DOCTOR: Doctor = {
  slug: "deepak-singh-panwar",
  name: { hi: "डॉ. दीपक सिंह पँवार", en: "Dr. Deepak Singh Panwar" },
  degrees: "M.B.B.S., M.S., M.Ch.",
  role: { hi: "वरिष्ठ परामर्शदाता न्यूरोसर्जन", en: "Senior Consultant Neurosurgeon" },
  reg: "UK MCI Reg. No. 3000",
  regBody: { hi: "मेडिकल काउंसिल", en: "Medical council" },
  regExtra: [],
  photo: "photos/team/deepak-singh-panwar",
  photoSizes: [480, 960],
  focus: "50% 40%",
  bookSlug: "consultation",
  quals: [
    {
      abbr: "M.B.B.S.",
      full: { hi: "बैचलर ऑफ़ मेडिसिन, बैचलर ऑफ़ सर्जरी", en: "Bachelor of Medicine, Bachelor of Surgery" },
      about: { hi: "भारत में डॉक्टर बनने की मूल डिग्री।", en: "The basic medical degree every doctor in India holds." },
      level: { hi: "मेडिकल डिग्री", en: "Medical degree" },
    },
    {
      abbr: "M.S.",
      full: { hi: "मास्टर ऑफ़ सर्जरी", en: "Master of Surgery" },
      about: { hi: "M.B.B.S. के बाद सर्जरी में पोस्ट-ग्रेजुएट डिग्री।", en: "A postgraduate degree in surgery, taken after M.B.B.S." },
      level: { hi: "पोस्ट-ग्रेजुएट", en: "Postgraduate" },
    },
    {
      abbr: "M.Ch.",
      full: { hi: "Magister Chirurgiae (न्यूरोसर्जरी)", en: "Magister Chirurgiae (Neurosurgery)" },
      about: { hi: "M.S. के बाद न्यूरोसर्जरी में सुपर-स्पेशियलिटी डिग्री। दिमाग़ और रीढ़ के ऑपरेशन इसी की ट्रेनिंग है।", en: "A super-speciality degree in neurosurgery, taken after M.S. It is the training for brain and spine surgery." },
      level: { hi: "सुपर-स्पेशियलिटी", en: "Super-speciality" },
    },
  ],
  past: [
    { hi: "पूर्व वरिष्ठ न्यूरोसर्जन, बेस हॉस्पिटल, हल्द्वानी", en: "Former Senior Neurosurgeon, Base Hospital, Haldwani" },
    { hi: "पूर्व वरिष्ठ न्यूरोसर्जन, सुशीला तिवारी हॉस्पिटल, हल्द्वानी", en: "Former Senior Neurosurgeon, Sushila Tiwari Hospital, Haldwani" },
  ],
  recognition: [
    { hi: "NSSA Spine 2021, भुवनेश्वर में डेलीगेट", en: "Delegate, NSSA Spine 2021, Bhubaneswar" },
    { hi: "नेशनल डॉक्टर्स डे पर टाइम्स ऑफ़ इंडिया द्वारा सम्मान", en: "Honoured by The Times of India on National Doctors' Day" },
  ],
};

/** Physiotherapy and occupational therapy. Details from his card and registration certificate. */
export const PRASHANT: Doctor = {
  slug: "prashant-joshi",
  name: { hi: "डॉ. प्रशांत जोशी", en: "Dr. Prashant Joshi" },
  degrees: "B.O.T., P.T.",
  role: { hi: "परामर्शदाता ऑक्यूपेशनल थेरेपिस्ट / फ़िज़ियोथेरेपिस्ट", en: "Consultant Occupational Therapist / Physiotherapist" },
  reg: "Uttarakhand Paramedical Council Reg. No. 529/009 OT (R-2)",
  regBody: { hi: "उत्तराखंड पैरामेडिकल काउंसिल", en: "Uttarakhand Paramedical Council" },
  regExtra: ["Reg. No. BOT/009, 22837/11"],
  photo: "photos/team/prashant-joshi",
  photoSizes: [480, 960],
  focus: "62% 40%",
  bookSlug: "physiotherapy",
  quals: [
    {
      abbr: "B.O.T.",
      full: { hi: "बैचलर ऑफ़ ऑक्यूपेशनल थेरेपी", en: "Bachelor of Occupational Therapy" },
      about: { hi: "बीमारी, चोट या ऑपरेशन के बाद रोज़ के काम (चलना, हाथ से काम, अपनी देखभाल) फिर से कर पाने के इलाज की डिग्री।", en: "Degree in helping patients get back to daily activities (walking, using the hands, self-care) after illness, injury or surgery." },
      institution: { hi: "राजकीय मेडिकल कॉलेज, हल्द्वानी (कुमाऊँ विश्वविद्यालय, नैनीताल)", en: "Government Medical College, Haldwani (Kumaun University, Nainital)" },
      level: { hi: "स्नातक डिग्री", en: "Bachelor's degree" },
    },
    {
      abbr: "P.T.",
      full: { hi: "फ़िज़ियोथेरेपी", en: "Physiotherapy" },
      about: { hi: "व्यायाम, सिकाई, बिजली की थेरेपी और हाथ से इलाज द्वारा दर्द और चलने-फिरने की तकलीफ़ का इलाज।", en: "Treating pain and movement problems with exercise, heat, electrotherapy and hands-on therapy." },
      institution: { hi: "C.C.M.T.R.I., कोलकाता", en: "C.C.M.T.R.I., Kolkata" },
    },
  ],
  past: [{ hi: "पहले रीकूप हॉस्पिटल, बेंगलुरु में", en: "Formerly at Recoup Hospital, Bangalore" }],
  recognition: [],
};

export const DOCTORS: Doctor[] = [DOCTOR, PRASHANT];

/**
 * Clinic staff, in the order a patient meets them. Experience comes from the
 * owner's handwritten sheet; leave `years` out when it was not given (never guess).
 * Photos: public/photos/team/<slug>-480.webp and -960.webp (4:5, face centred).
 * No phone numbers here on purpose.
 */
export type StaffMember = { slug: string; name: T; role: T; dept: T; years?: number; note?: T };

export const TEAM: StaffMember[] = [
  { slug: "deesha-mulani", name: { hi: "दीशा मुलानी", en: "Deesha Mulani" }, role: { hi: "रिसेप्शनिस्ट", en: "Receptionist" }, dept: { hi: "रिसेप्शन", en: "Front desk" }, years: 1 },
  { slug: "soniya-rawat", name: { hi: "सोनिया रावत", en: "Soniya Rawat" }, role: { hi: "ओपीडी सहायक", en: "OPD assistant" }, dept: { hi: "ओपीडी", en: "OPD" }, years: 5 },
  {
    slug: "seema-bhandari",
    name: { hi: "सीमा भंडारी", en: "Seema Bhandari" },
    role: { hi: "फ़िज़ियोथेरेपी स्टाफ़", en: "Physiotherapy staff" },
    dept: { hi: "फ़िज़ियोथेरेपी", en: "Physiotherapy" },
    years: 4,
    note: { hi: "डॉ. प्रशांत जोशी के साथ", en: "Works with Dr. Prashant Joshi" },
  },
  { slug: "babita-bhatt", name: { hi: "बबीता भट्ट", en: "Babita Bhatt" }, role: { hi: "रेडियोग्राफ़र (एक्स-रे टेक्नीशियन)", en: "Radiographer (X-ray technician)" }, dept: { hi: "एक्स-रे · लोटस डायग्नोस्टिक", en: "X-ray · Lotus Diagnostic" }, years: 1 },
  { slug: "zikra-gauhar", name: { hi: "ज़िक्रा गौहर", en: "Zikra Gauhar" }, role: { hi: "लैब टेक्नीशियन", en: "Lab technician" }, dept: { hi: "लैब · लोटस डायग्नोस्टिक", en: "Lab · Lotus Diagnostic" } },
  { slug: "babita-bisht", name: { hi: "बबीता बिष्ट", en: "Babita Bisht" }, role: { hi: "फ़ार्मासिस्ट", en: "Pharmacist" }, dept: { hi: "दक्ष मेडिकल स्टोर", en: "Daksh Medical Store" }, years: 2 },
  { slug: "ankita-adhikari", name: { hi: "अंकिता अधिकारी", en: "Ankita Adhikari" }, role: { hi: "फ़ार्मासिस्ट", en: "Pharmacist" }, dept: { hi: "दक्ष मेडिकल स्टोर", en: "Daksh Medical Store" }, years: 1 },
  { slug: "harsh-vardhan", name: { hi: "हर्ष वर्धन", en: "Harsh Vardhan" }, role: { hi: "ओ.टी. टेक्नीशियन", en: "OT technician" }, dept: { hi: "ओ.टी.", en: "OT" }, years: 5 },
];

export const experience = (years: number, lang: Lang) =>
  lang === "hi" ? `${years} साल का अनुभव` : `${years} ${years === 1 ? "year's" : "years'"} experience`;

export const FACILITIES: { photo: string; name: T; note: T }[] = [
  { photo: "reception", name: { hi: "रिसेप्शन", en: "Reception" }, note: { hi: "टोकन और रजिस्ट्रेशन", en: "Tokens and registration" } },
  { photo: "xray", name: { hi: "डिजिटल एक्स-रे रूम", en: "Digital X-ray room" }, note: { hi: "रिपोर्ट उसी दिन", en: "Same-day images" } },
  { photo: "ncv", name: { hi: "NCV · EMG · EEG लैब", en: "NCV · EMG · EEG lab" }, note: { hi: "नस और दिमाग़ की जाँच", en: "Nerve and brain tests" } },
  { photo: "physio", name: { hi: "फ़िज़ियोथेरेपी", en: "Physiotherapy" }, note: { hi: "ट्रैक्शन, IFT, व्यायाम", en: "Traction, IFT, exercise" } },
  { photo: "daycare", name: { hi: "डे-केयर बेड", en: "Day-care beds" }, note: { hi: "मॉनिटर के साथ", en: "With monitors" } },
  { photo: "pharmacy", name: { hi: "दक्ष मेडिकल स्टोर", en: "Daksh Medical Store" }, note: { hi: "क्लिनिक के अंदर", en: "Inside the clinic" } },
  { photo: "corridor", name: { hi: "प्रतीक्षा कक्ष", en: "Waiting area" }, note: { hi: "AC, बैठने की जगह", en: "Air-conditioned seating" } },
];
