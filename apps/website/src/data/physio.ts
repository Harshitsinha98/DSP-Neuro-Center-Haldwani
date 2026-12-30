/**
 * Content of the Physiotherapy page (/physiotherapy). Only what the clinic actually
 * does is described: traction, IFT / electrotherapy, heat, exercise and occupational
 * therapy by Dr. Prashant Joshi and the physiotherapy team, after the doctor's advice.
 * No cure claims, no numbers of patients, no fees (the live fee comes from the API).
 */
import type { T } from "./content";

export const PHYSIO_PAGE = {
  title: {
    hi: "फ़िज़ियोथेरेपी, हल्द्वानी | DSP Neuro Center",
    en: "Physiotherapy in Haldwani | DSP Neuro Center",
  },
  description: {
    hi: "कमर-गर्दन दर्द, साइटिका, लकवे और ऑपरेशन के बाद रिकवरी। डॉ. प्रशांत जोशी की देखरेख में ट्रैक्शन, IFT, सिकाई और व्यायाम, न्यूरोसर्जन के क्लिनिक में ही। ऑनलाइन बुक करें।",
    en: "Recovery from back and neck pain, sciatica, stroke and surgery. Traction, IFT, heat and exercise under Dr. Prashant Joshi, inside a neurosurgeon's clinic. Book online.",
  } as T,
  eyebrow: { hi: "फ़िज़ियोथेरेपी · न्यूरो रिहैब", en: "Physiotherapy · Neuro rehab" } as T,
  h1: { hi: "दर्द में राहत, और फिर से चलने-फिरने की ताक़त", en: "Relief from pain, and strength to move again" } as T,
  intro: {
    hi: "रीढ़ और नसों की तकलीफ़ में सिर्फ़ दवा काफ़ी नहीं होती। न्यूरोसर्जन के क्लिनिक में ही अलग थेरेपी रूम है, जहाँ डॉक्टर की सलाह के अनुसार प्रशिक्षित फ़िज़ियोथेरेपिस्ट हर सेशन करवाते हैं।",
    en: "For spine and nerve problems, medicine alone is often not enough. The clinic has its own therapy room, where trained physiotherapists give every session as the doctor advises.",
  } as T,
  facts: [
    { hi: "डॉ. प्रशांत जोशी की देखरेख में", en: "Under Dr. Prashant Joshi" },
    { hi: "हर सेशन लगभग 30 मिनट", en: "About 30 minutes a session" },
    { hi: "न्यूरोसर्जन और X-ray / NCV उसी इमारत में", en: "Neurosurgeon, X-ray and NCV in the same building" },
  ] as T[],

  conditionsTitle: { hi: "किन तकलीफ़ों में", en: "What we help with" } as T,
  conditionsLede: {
    hi: "ज़्यादातर मरीज़ इन तकलीफ़ों के लिए आते हैं। आपकी तकलीफ़ इनमें न हो तो भी पूछ सकते हैं।",
    en: "Most patients come for these. If yours is not listed, you can still ask.",
  } as T,
  conditions: [
    { name: { hi: "कमर दर्द, स्लिप डिस्क और साइटिका", en: "Back pain, slipped disc and sciatica" }, note: { hi: "कमर से पैर तक जाता दर्द, झुनझुनी", en: "Pain running from the back into the leg, tingling" }, link: "back-pain-sciatica" },
    { name: { hi: "गर्दन दर्द और सर्वाइकल", en: "Neck pain and cervical problems" }, note: { hi: "गर्दन की अकड़न, हाथ में दर्द या झनझनाहट", en: "Stiff neck, pain or tingling in the arm" }, link: "neck-pain-cervical" },
    { name: { hi: "लकवे (स्ट्रोक) के बाद रिकवरी", en: "Recovery after stroke" }, note: { hi: "कमज़ोर हाथ-पैर, चलना और संतुलन फिर से सीखना", en: "Weak limbs, learning to walk and balance again" }, link: "stroke-paralysis" },
    { name: { hi: "नसों की कमज़ोरी और सुन्नपन", en: "Nerve weakness and numbness" }, note: { hi: "पैरों में जलन, पकड़ कमज़ोर होना", en: "Burning feet, weak grip" }, link: "neuropathy-numbness" },
    { name: { hi: "सिर और रीढ़ की चोट के बाद", en: "After head and spine injury" }, note: { hi: "चोट के बाद अकड़न और कमज़ोरी", en: "Stiffness and weakness after an injury" }, link: "head-spine-injury" },
    { name: { hi: "ऑपरेशन के बाद रिकवरी", en: "Recovery after surgery" }, note: { hi: "रीढ़ या दिमाग़ के ऑपरेशन के बाद धीरे-धीरे वापसी", en: "Getting back gradually after spine or brain surgery" } },
    { name: { hi: "कंधा, घुटना और जोड़ों का दर्द", en: "Shoulder, knee and joint pain" }, note: { hi: "जकड़ा कंधा, घुटने का दर्द, चोट के बाद अकड़न", en: "Stiff shoulder, knee pain, stiffness after injury" } },
    { name: { hi: "चेहरे का लकवा", en: "Facial weakness (Bell's palsy)" }, note: { hi: "डॉक्टर की जाँच के बाद व्यायाम और थेरेपी", en: "Exercise and therapy after the doctor's check-up" } },
  ] as { name: T; note: T; link?: string }[],

  treatmentsTitle: { hi: "इलाज के तरीके", en: "How we treat" } as T,
  treatmentsLede: {
    hi: "सबको एक जैसा इलाज नहीं दिया जाता। पहले दिन की जाँच के बाद आपके लिए अलग प्लान बनता है।",
    en: "Nobody gets the same routine. After the first assessment you get a plan made for you.",
  } as T,
  treatments: [
    { name: { hi: "ट्रैक्शन", en: "Traction" }, about: { hi: "कमर या गर्दन की रीढ़ पर दबाव कम करने के लिए, डॉक्टर की सलाह पर।", en: "Eases pressure on the lower back or neck spine, when the doctor advises it." } },
    { name: { hi: "IFT और इलेक्ट्रोथेरेपी", en: "IFT and electrotherapy" }, about: { hi: "हल्की बिजली की तरंगों से दर्द और मांसपेशियों की ऐंठन में राहत।", en: "Gentle electrical currents to ease pain and muscle spasm." } },
    { name: { hi: "गर्म सिकाई", en: "Heat therapy" }, about: { hi: "अकड़ी मांसपेशियों को ढीला करने के लिए, व्यायाम से पहले।", en: "Loosens stiff muscles, usually before exercise." } },
    { name: { hi: "व्यायाम और स्ट्रेचिंग", en: "Exercise and stretching" }, about: { hi: "कमज़ोर मांसपेशियों को मज़बूत करने और जोड़ों की चाल लौटाने के लिए, सही तरीके से सिखाकर।", en: "Strengthens weak muscles and restores joint movement, taught the right way." } },
    { name: { hi: "चलने और संतुलन की ट्रेनिंग", en: "Walking and balance training" }, about: { hi: "लकवे या ऑपरेशन के बाद क़दम-क़दम पर, सहारे के साथ।", en: "Step by step with support, after a stroke or surgery." } },
    { name: { hi: "ऑक्यूपेशनल थेरेपी", en: "Occupational therapy" }, about: { hi: "रोज़ के काम (खाना, कपड़े पहनना, हाथ से काम) फिर से करना सिखाना।", en: "Getting back to daily tasks such as eating, dressing and using the hands." } },
    { name: { hi: "सही मुद्रा और घर के व्यायाम", en: "Posture and home exercises" }, about: { hi: "बैठने, उठने और काम करने का सही तरीका, और घर के लिए छोटा व्यायाम प्लान।", en: "How to sit, lift and work, plus a short exercise plan for home." } },
  ] as { name: T; about: T }[],

  stepsTitle: { hi: "सेशन कैसे चलते हैं", en: "How it works" } as T,
  steps: [
    { name: { hi: "डॉक्टर की जाँच", en: "Doctor's check-up" }, about: { hi: "नई तकलीफ़ में पहले न्यूरोसर्जन देखते हैं और ज़रूरत हो तो X-ray या NCV उसी दिन हो जाता है, ताकि पता चले कि फ़िज़ियोथेरेपी ही सही इलाज है।", en: "For a new problem the neurosurgeon sees you first, and an X-ray or NCV can be done the same day, so you know physiotherapy is the right treatment." } },
    { name: { hi: "पहले दिन फ़िज़ियो जाँच और प्लान", en: "First-day assessment and plan" }, about: { hi: "तकलीफ़, ताक़त और चाल की जाँच के बाद बताया जाता है कि क्या-क्या इलाज होगा और कितने दिन लग सकते हैं।", en: "After checking your pain, strength and movement, you are told what the treatment will be and roughly how long it may take." } },
    { name: { hi: "रोज़ या एक दिन छोड़कर सेशन", en: "Daily or alternate-day sessions" }, about: { hi: "हर सेशन लगभग 30 मिनट। तकलीफ़ के हिसाब से इलाज और व्यायाम बदलते रहते हैं।", en: "About 30 minutes each. Treatment and exercises are adjusted as you improve." } },
    { name: { hi: "घर के व्यायाम और फ़ॉलो-अप", en: "Home exercises and follow-up" }, about: { hi: "घर पर करने के व्यायाम सिखाए जाते हैं। ज़रूरत हो तो डॉक्टर दोबारा देखते हैं।", en: "You learn exercises to continue at home, and the doctor reviews you again if needed." } },
  ] as { name: T; about: T }[],

  teamTitle: { hi: "आपकी थेरेपी कौन करेगा", en: "Who treats you" } as T,
  teamLede: {
    hi: "आपका इलाज डॉक्टर की सलाह पर बनता है और क्लिनिक के फ़िज़ियोथेरेपी स्टाफ़ करवाते हैं।",
    en: "Your treatment follows the doctor's advice and is carried out by the clinic's physiotherapy team.",
  } as T,

  prepTitle: { hi: "पहली बार आने से पहले", en: "Before your first visit" } as T,
  prep: [
    { hi: "पुरानी रिपोर्ट, X-ray और MRI की फ़िल्म साथ लाएँ", en: "Bring old reports, X-rays and MRI films" },
    { hi: "ढीले, आरामदायक कपड़े पहनें", en: "Wear loose, comfortable clothes" },
    { hi: "चल रही दवाइयों की पर्ची साथ रखें", en: "Carry the prescription of your current medicines" },
    { hi: "बुज़ुर्ग या लकवे के मरीज़ के साथ एक परिजन ज़रूर आएँ", en: "An elderly or paralysed patient should come with a family member" },
    { hi: "बुकिंग के समय बता दें कि सहारे की ज़रूरत है", en: "Tell us while booking if you need support to walk" },
  ] as T[],

  warnTitle: { hi: "इन हालात में पहले डॉक्टर को दिखाएँ", en: "See the doctor first if you have" } as T,
  warnLede: {
    hi: "ये ख़तरे के निशान हैं। इनमें फ़िज़ियोथेरेपी का इंतज़ार न करें, उसी दिन डॉक्टर को दिखाएँ।",
    en: "These are warning signs. Do not wait for physiotherapy; see the doctor the same day.",
  } as T,
  warn: [
    { hi: "पेशाब या पाख़ाना रुक जाना या अपने आप निकल जाना", en: "Loss of control of urine or stools" },
    { hi: "दोनों पैरों में अचानक कमज़ोरी या सुन्नपन", en: "Sudden weakness or numbness in both legs" },
    { hi: "तेज़ बुखार के साथ कमर दर्द", en: "Back pain with high fever" },
    { hi: "गिरने या चोट के बाद तेज़ दर्द, ख़ासकर गर्दन या कमर में", en: "Severe pain after a fall or injury, especially in the neck or back" },
    { hi: "अचानक चेहरा टेढ़ा होना, बोलने में दिक़्क़त या एक तरफ़ कमज़ोरी", en: "Sudden drooping of the face, trouble speaking or weakness on one side" },
  ] as T[],

  faqTitle: { hi: "अक्सर पूछे जाने वाले सवाल", en: "Common questions" } as T,
  faqs: [
    { q: { hi: "क्या फ़िज़ियोथेरेपी के लिए पहले डॉक्टर को दिखाना ज़रूरी है?", en: "Do I need to see the doctor before physiotherapy?" }, a: { hi: "नई तकलीफ़, ख़ासकर कमर, गर्दन या नसों की, में पहले डॉक्टर की जाँच ठीक रहती है, क्योंकि कभी-कभी जाँच या दवा पहले ज़रूरी होती है। जिनका इलाज पहले से चल रहा है वे सीधे फ़िज़ियोथेरेपी बुक कर सकते हैं।", en: "For a new problem, especially of the back, neck or nerves, it is better to be checked by the doctor first, because a test or medicine is sometimes needed before therapy. If your treatment is already going on, you can book physiotherapy directly." } },
    { q: { hi: "कितने सेशन लगेंगे?", en: "How many sessions will I need?" }, a: { hi: "यह तकलीफ़ पर निर्भर करता है। पहले दिन की जाँच के बाद अंदाज़ा बताया जाता है, और आराम के हिसाब से प्लान बदला जाता है।", en: "It depends on the problem. You get an estimate after the first assessment, and the plan is adjusted as you improve." } },
    { q: { hi: "क्या थेरेपी में दर्द होगा?", en: "Will the therapy hurt?" }, a: { hi: "इलाज सहने लायक़ रखा जाता है। कुछ व्यायाम में खिंचाव लग सकता है, पर ज़्यादा दर्द हो तो तुरंत बता दें, थेरेपिस्ट तरीका बदल देंगे।", en: "Treatment is kept tolerable. Some exercises feel like a stretch, but tell the therapist at once if it hurts too much and they will change the method." } },
    { q: { hi: "फ़ीस कितनी है?", en: "What is the fee?" }, a: { hi: "सेशन की फ़ीस रिसेप्शन पर या फ़ोन करके पूछ लें। जब फ़ीस सेट होती है तो वह बुकिंग बटन के पास भी दिखती है।", en: "Ask at reception or call for the session fee. When the fee is set, it also shows next to the booking button." } },
    { q: { hi: "क्या घर पर करने के लिए व्यायाम बताए जाते हैं?", en: "Will I get exercises to do at home?" }, a: { hi: "हाँ। सही तरीका सिखाकर घर के लिए छोटा व्यायाम प्लान दिया जाता है, ताकि सेशन के बीच के दिनों में भी रिकवरी चलती रहे।", en: "Yes. You are shown the right way and given a short plan, so recovery continues on the days between sessions." } },
    { q: { hi: "सेशन का समय कैसे लूँ?", en: "How do I get a session time?" }, a: { hi: "ऊपर के बटन से ऑनलाइन टोकन बुक करें या क्लिनिक पर फ़ोन करें। बुकिंग की पुष्टि WhatsApp पर आती है।", en: "Book a token online with the button above or call the clinic. The booking is confirmed on WhatsApp." } },
  ] as { q: T; a: T }[],

  ctaTitle: { hi: "दर्द को बढ़ने न दें", en: "Don't let the pain wait" } as T,
  ctaText: { hi: "आज ही टोकन बुक करें, या फ़ोन करके अपनी तकलीफ़ बताएँ।", en: "Book a token today, or call and tell us what is wrong." } as T,
};
