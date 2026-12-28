import type { T } from "./content";

/** Photos from the clinic (public/photos/gallery/<src>-640.webp and -1280.webp). */
export type GalleryPhoto = { src: string; cat: GalleryCat; shape: "portrait" | "landscape"; alt: T };
export type GalleryCat = "clinic" | "team" | "tests" | "awards";

export const GALLERY_CATS: { key: GalleryCat | "all"; label: T }[] = [
  { key: "all", label: { hi: "सभी", en: "All" } },
  { key: "clinic", label: { hi: "क्लिनिक", en: "Clinic" } },
  { key: "team", label: { hi: "डॉक्टर और टीम", en: "Doctor & team" } },
  { key: "tests", label: { hi: "जाँच और इलाज", en: "Tests & care" } },
  { key: "awards", label: { hi: "सम्मान", en: "Recognition" } },
];

export const GALLERY: GalleryPhoto[] = [
  { src: "front", cat: "clinic", shape: "landscape", alt: { hi: "न्यू आई.टी.आई. रोड पर क्लिनिक का मुख्य द्वार", en: "Clinic entrance on New I.T.I. Road" } },
  { src: "building", cat: "clinic", shape: "portrait", alt: { hi: "DSP Neuro Center की इमारत", en: "The DSP Neuro Center building" } },
  { src: "entrance", cat: "clinic", shape: "landscape", alt: { hi: "काँच का प्रवेश द्वार और रिसेप्शन", en: "Glass entrance and reception" } },
  { src: "signboard", cat: "clinic", shape: "portrait", alt: { hi: "सुविधाओं का बोर्ड", en: "Board listing the facilities" } },
  { src: "reception", cat: "clinic", shape: "landscape", alt: { hi: "रिसेप्शन डेस्क", en: "Reception desk" } },
  { src: "waiting", cat: "clinic", shape: "portrait", alt: { hi: "प्रतीक्षा कक्ष और टीवी स्क्रीन", en: "Waiting area with the token screen" } },
  { src: "corridor", cat: "clinic", shape: "portrait", alt: { hi: "हरियाली वाला गलियारा", en: "Corridor with plants" } },
  { src: "hall", cat: "clinic", shape: "portrait", alt: { hi: "अंदर का हॉल", en: "Inside the clinic" } },
  { src: "doctor", cat: "team", shape: "portrait", alt: { hi: "डॉ. दीपक सिंह पँवार", en: "Dr. Deepak Singh Panwar" } },
  { src: "doctor-desk", cat: "team", shape: "landscape", alt: { hi: "डॉक्टर का केबिन", en: "The doctor's cabin" } },
  { src: "team", cat: "team", shape: "landscape", alt: { hi: "डॉक्टर और क्लिनिक की टीम", en: "The doctor with the clinic team" } },
  { src: "doctor-cabin", cat: "team", shape: "landscape", alt: { hi: "परामर्श के लिए तैयार", en: "Ready for consultation" } },
  { src: "models", cat: "team", shape: "portrait", alt: { hi: "डॉक्टर की मेज़ पर दिमाग़ के मॉडल", en: "Brain models on the doctor's desk" } },
  { src: "xray-room", cat: "tests", shape: "portrait", alt: { hi: "डिजिटल एक्स-रे मशीन", en: "Digital X-ray machine" } },
  { src: "xray-scan", cat: "tests", shape: "portrait", alt: { hi: "एक्स-रे लेते हुए", en: "An X-ray being taken" } },
  { src: "xray-screen", cat: "tests", shape: "landscape", alt: { hi: "कुछ मिनट में डिजिटल रिपोर्ट", en: "Digital images in minutes" } },
  { src: "xray-image", cat: "tests", shape: "portrait", alt: { hi: "गर्दन का डिजिटल एक्स-रे", en: "Digital neck X-ray" } },
  { src: "ncv-lab", cat: "tests", shape: "landscape", alt: { hi: "NCV · EMG · EEG लैब", en: "NCV · EMG · EEG lab" } },
  { src: "physio", cat: "tests", shape: "landscape", alt: { hi: "फ़िज़ियोथेरेपी रूम", en: "Physiotherapy room" } },
  { src: "physio-2", cat: "tests", shape: "landscape", alt: { hi: "ट्रैक्शन और थेरेपी बेड", en: "Traction and therapy beds" } },
  { src: "daycare", cat: "tests", shape: "landscape", alt: { hi: "डे-केयर बेड", en: "Day-care beds" } },
  { src: "pharmacy", cat: "tests", shape: "landscape", alt: { hi: "दक्ष मेडिकल स्टोर", en: "Daksh Medical Store" } },
  { src: "pharmacy-counter", cat: "tests", shape: "landscape", alt: { hi: "दवा काउंटर", en: "Pharmacy counter" } },
  { src: "nssa", cat: "awards", shape: "portrait", alt: { hi: "NSSA Spine 2021 प्रमाणपत्र", en: "NSSA Spine 2021 certificate" } },
  { src: "toi", cat: "awards", shape: "portrait", alt: { hi: "टाइम्स ऑफ़ इंडिया सम्मान", en: "Times of India appreciation" } },
  { src: "memento", cat: "awards", shape: "portrait", alt: { hi: "सम्मान पत्र", en: "Memento of appreciation" } },
  { src: "conference", cat: "awards", shape: "landscape", alt: { hi: "राष्ट्रीय सम्मेलन में डॉक्टर", en: "The doctor at a national conference" } },
  { src: "brain-poster", cat: "awards", shape: "portrait", alt: { hi: "दिमाग़ के काम पर पोस्टर", en: "Poster on brain function" } },
];
