-- Test list (Lotus Diagnostic, the clinic's lab and imaging unit), per-test amounts
-- on department tasks, the Lotus Diagnostic bill, and collecting payments by
-- the clinic's own UPI QR or a Razorpay QR from the same screen.

CREATE TABLE lab_tests (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL,                 -- blood, xray, ct, mri, usg, neuro
  department  TEXT NOT NULL,                 -- task department it goes to
  rate        INTEGER,                       -- rupees, NULL = not fixed (staff enter it)
  last_amount INTEGER,                       -- last amount entered, suggested next time
  gst_rate    REAL NOT NULL DEFAULT 0,       -- healthcare services are usually exempt
  sac         TEXT NOT NULL DEFAULT '9993',
  sided       INTEGER NOT NULL DEFAULT 0,    -- ask Rt / Lt / Both
  main        INTEGER NOT NULL DEFAULT 0,    -- shown first
  addon       INTEGER NOT NULL DEFAULT 0,    -- added to another test (e.g. MRI contrast)
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_lab_tests_cat ON lab_tests(category, sort_order);
INSERT INTO lab_tests (id, name, category, department, rate, sided, main, addon, sort_order) VALUES
('tst_x_ray_cervical_spine_ap_lat', 'X-ray Cervical Spine AP/Lat', 'xray', 'xray', NULL, 0, 1, 0, 0),
('tst_x_ray_dorsal_spine_ap_lat', 'X-ray Dorsal Spine AP/Lat', 'xray', 'xray', NULL, 0, 1, 0, 10),
('tst_x_ray_lumbar_spine_ap_lat', 'X-ray Lumbar Spine AP/Lat', 'xray', 'xray', NULL, 0, 1, 0, 20),
('tst_x_ray_pelvis_with_both_hip_ap', 'X-ray Pelvis with Both Hip AP', 'xray', 'xray', NULL, 0, 1, 0, 30),
('tst_x_ray_shoulder_ap', 'X-ray Shoulder AP', 'xray', 'xray', NULL, 1, 1, 0, 40),
('tst_x_ray_both_knee_ap_lat', 'X-ray Both Knee AP/Lat', 'xray', 'xray', NULL, 0, 1, 0, 50),
('tst_x_ray_chest_pa', 'X-ray Chest PA', 'xray', 'xray', NULL, 0, 1, 0, 60),
('tst_x_ray_chest_ap', 'X-ray Chest AP', 'xray', 'xray', NULL, 0, 1, 0, 70),
('tst_x_ray_abdomen_erect_supine', 'X-ray Abdomen Erect/Supine', 'xray', 'xray', NULL, 0, 0, 0, 80),
('tst_x_ray_arm_humerus_ap_lat', 'X-ray Arm/Humerus AP/Lat', 'xray', 'xray', NULL, 1, 0, 0, 90),
('tst_x_ray_elbow_ap_lat', 'X-ray Elbow AP/Lat', 'xray', 'xray', NULL, 1, 0, 0, 100),
('tst_x_ray_forearm_ap_lat', 'X-ray Forearm AP/Lat', 'xray', 'xray', NULL, 1, 0, 0, 110),
('tst_x_ray_wrist_ap_lat', 'X-ray Wrist AP/Lat', 'xray', 'xray', NULL, 1, 0, 0, 120),
('tst_x_ray_hand_ap_lat', 'X-ray Hand AP/Lat', 'xray', 'xray', NULL, 1, 0, 0, 130),
('tst_x_ray_femur_ap_lat', 'X-ray Femur AP/Lat', 'xray', 'xray', NULL, 1, 0, 0, 140),
('tst_x_ray_leg_ap_lat', 'X-ray Leg AP/Lat', 'xray', 'xray', NULL, 1, 0, 0, 150),
('tst_x_ray_ankle_ap_lat', 'X-ray Ankle AP/Lat', 'xray', 'xray', NULL, 1, 0, 0, 160),
('tst_x_ray_foot_ap_oblique', 'X-ray Foot AP/Oblique', 'xray', 'xray', NULL, 1, 0, 0, 170),
('tst_x_ray_mastoid_ap_lat', 'X-ray Mastoid AP/Lat', 'xray', 'xray', NULL, 1, 0, 0, 180),
('tst_ncct_head', 'NCCT Head', 'ct', 'ct', NULL, 0, 1, 0, 190),
('tst_cect_head', 'CECT Head', 'ct', 'ct', NULL, 0, 0, 0, 200),
('tst_ct_head_with_pns', 'CT Head with PNS', 'ct', 'ct', NULL, 0, 0, 0, 210),
('tst_ct_head_with_neck', 'CT Head with Neck', 'ct', 'ct', NULL, 0, 0, 0, 220),
('tst_ncct_neck', 'NCCT Neck', 'ct', 'ct', NULL, 0, 0, 0, 230),
('tst_cect_neck', 'CECT Neck', 'ct', 'ct', NULL, 0, 0, 0, 240),
('tst_hrct_temporal_bone_3d', 'HRCT Temporal Bone 3D', 'ct', 'ct', NULL, 0, 0, 0, 250),
('tst_cect_temporal_bone', 'CECT Temporal Bone', 'ct', 'ct', NULL, 0, 0, 0, 260),
('tst_ncct_temporal_bone', 'NCCT Temporal Bone', 'ct', 'ct', NULL, 0, 0, 0, 270),
('tst_ncct_face_with_3d', 'NCCT Face with 3D', 'ct', 'ct', NULL, 0, 0, 0, 280),
('tst_cect_face', 'CECT Face', 'ct', 'ct', NULL, 0, 0, 0, 290),
('tst_ncct_abdomen', 'NCCT Abdomen', 'ct', 'ct', NULL, 0, 0, 0, 300),
('tst_cect_abdomen', 'CECT Abdomen', 'ct', 'ct', NULL, 0, 0, 0, 310),
('tst_ncct_kub', 'NCCT KUB', 'ct', 'ct', NULL, 0, 0, 0, 320),
('tst_cect_kub', 'CECT KUB', 'ct', 'ct', NULL, 0, 0, 0, 330),
('tst_ct_cervical_spine', 'CT Cervical Spine', 'ct', 'ct', NULL, 0, 1, 0, 340),
('tst_cect_cervical_spine', 'CECT Cervical Spine', 'ct', 'ct', NULL, 0, 0, 0, 350),
('tst_ct_lumbar_spine', 'CT Lumbar Spine', 'ct', 'ct', NULL, 0, 1, 0, 360),
('tst_cect_lumbar_spine', 'CECT Lumbar Spine', 'ct', 'ct', NULL, 0, 0, 0, 370),
('tst_ct_hip_joint_with_pelvis', 'CT Hip Joint with Pelvis', 'ct', 'ct', NULL, 0, 0, 0, 380),
('tst_cect_pelvis', 'CECT Pelvis', 'ct', 'ct', NULL, 0, 0, 0, 390),
('tst_ncct_si_joints', 'NCCT SI Joints', 'ct', 'ct', NULL, 0, 0, 0, 400),
('tst_cect_si_joints', 'CECT SI Joints', 'ct', 'ct', NULL, 0, 0, 0, 410),
('tst_ct_angiography_brain', 'CT Angiography Brain', 'ct', 'ct', NULL, 0, 0, 0, 420),
('tst_ct_angiography_neck', 'CT Angiography Neck', 'ct', 'ct', NULL, 0, 0, 0, 430),
('tst_ct_angiography_upper_limb', 'CT Angiography Upper Limb', 'ct', 'ct', NULL, 1, 0, 0, 440),
('tst_ct_angiography_lower_limb', 'CT Angiography Lower Limb', 'ct', 'ct', NULL, 1, 0, 0, 450),
('tst_mri_brain', 'MRI Brain', 'mri', 'mri', '6500', 0, 1, 0, 460),
('tst_mri_brain_mra', 'MRI Brain MRA', 'mri', 'mri', '3500', 0, 0, 0, 470),
('tst_mri_brain_mrv', 'MRI Brain MRV', 'mri', 'mri', '3500', 0, 0, 0, 480),
('tst_mri_brain_angio', 'MRI Brain Angio', 'mri', 'mri', '3500', 0, 0, 0, 490),
('tst_mri_brain_with_mra', 'MRI Brain with MRA', 'mri', 'mri', '9500', 0, 0, 0, 500),
('tst_mri_brain_with_mrv', 'MRI Brain with MRV', 'mri', 'mri', '9500', 0, 0, 0, 510),
('tst_mri_brain_with_angio', 'MRI Brain with Angio', 'mri', 'mri', '9500', 0, 0, 0, 520),
('tst_mri_brain_with_mra_mrv', 'MRI Brain with MRA/MRV', 'mri', 'mri', '12500', 0, 0, 0, 530),
('tst_mri_brain_with_orbit', 'MRI Brain with Orbit', 'mri', 'mri', '13000', 0, 0, 0, 540),
('tst_mri_brain_with_spectroscopy_mrs_contrast', 'MRI Brain with Spectroscopy (MRS) + Contrast', 'mri', 'mri', '12000', 0, 0, 0, 550),
('tst_mri_breast', 'MRI Breast', 'mri', 'mri', '9000', 1, 0, 0, 560),
('tst_mri_cervical_spine_cv_junction', 'MRI Cervical Spine / CV Junction', 'mri', 'mri', '6500', 0, 1, 0, 570),
('tst_mri_cervico_dorsal_spine', 'MRI Cervico Dorsal Spine', 'mri', 'mri', '6500', 0, 0, 0, 580),
('tst_mri_dorsal_spine', 'MRI Dorsal Spine', 'mri', 'mri', '6500', 0, 1, 0, 590),
('tst_mri_dorso_lumbar_spine', 'MRI Dorso Lumbar Spine', 'mri', 'mri', '6500', 0, 0, 0, 600),
('tst_mri_neck', 'MRI Neck', 'mri', 'mri', '6500', 0, 0, 0, 610),
('tst_mri_face', 'MRI Face', 'mri', 'mri', '6500', 0, 0, 0, 620),
('tst_mri_fistulography', 'MRI Fistulography', 'mri', 'mri', '6500', 0, 0, 0, 630),
('tst_mri_hand', 'MRI Hand', 'mri', 'mri', '6500', 1, 0, 0, 640),
('tst_mri_hip_joints', 'MRI Hip Joints', 'mri', 'mri', '6500', 0, 0, 0, 650),
('tst_mri_knee_joint', 'MRI Knee Joint', 'mri', 'mri', '6500', 1, 0, 0, 660),
('tst_mri_ls_spine', 'MRI LS Spine', 'mri', 'mri', '6500', 0, 1, 0, 670),
('tst_mri_leg', 'MRI Leg', 'mri', 'mri', '6500', 1, 0, 0, 680),
('tst_mri_lower_abdomen', 'MRI Lower Abdomen', 'mri', 'mri', '6500', 0, 0, 0, 690),
('tst_mrcp', 'MRCP', 'mri', 'mri', '7000', 0, 0, 0, 700),
('tst_mri_contrast_add_on', 'MRI Contrast (add-on)', 'mri', 'mri', '2000', 0, 0, 1, 710),
('tst_mri_orbit', 'MRI Orbit', 'mri', 'mri', '6500', 0, 0, 0, 720),
('tst_mri_si_joints', 'MRI SI Joints', 'mri', 'mri', '6500', 0, 0, 0, 730),
('tst_mri_screening', 'MRI Screening', 'mri', 'mri', '2500', 0, 0, 0, 740),
('tst_mri_shoulder_joint', 'MRI Shoulder Joint', 'mri', 'mri', '6500', 1, 0, 0, 750),
('tst_mri_thigh', 'MRI Thigh', 'mri', 'mri', '6500', 1, 0, 0, 760),
('tst_mri_thoracic_spine', 'MRI Thoracic Spine', 'mri', 'mri', '6500', 0, 0, 0, 770),
('tst_mri_whole_spine_screening_tim', 'MRI Whole Spine Screening (TIM)', 'mri', 'mri', '3000', 0, 1, 0, 780),
('tst_mri_upper_abdomen', 'MRI Upper Abdomen', 'mri', 'mri', '6500', 0, 0, 0, 790),
('tst_mri_whole_abdomen', 'MRI Whole Abdomen', 'mri', 'mri', '11000', 0, 0, 0, 800),
('tst_mri_wrist_joint', 'MRI Wrist Joint', 'mri', 'mri', '6500', 1, 0, 0, 810),
('tst_cbc', 'CBC', 'blood', 'pathology', NULL, 0, 1, 0, 820),
('tst_hbsag', 'HBsAg', 'blood', 'pathology', NULL, 0, 0, 0, 830),
('tst_hla_b27_pcr', 'HLA-B27 PCR', 'blood', 'pathology', NULL, 0, 0, 0, 840),
('tst_rbs', 'RBS', 'blood', 'pathology', NULL, 0, 1, 0, 850),
('tst_urine_examination', 'Urine Examination', 'blood', 'pathology', NULL, 0, 0, 0, 860),
('tst_lft', 'LFT', 'blood', 'pathology', NULL, 0, 1, 0, 870),
('tst_kft', 'KFT', 'blood', 'pathology', NULL, 0, 1, 0, 880),
('tst_vitamin_b12', 'Vitamin B12', 'blood', 'pathology', NULL, 0, 1, 0, 890),
('tst_vitamin_d', 'Vitamin D', 'blood', 'pathology', NULL, 0, 1, 0, 900),
('tst_anti_ccp', 'Anti-CCP', 'blood', 'pathology', NULL, 0, 0, 0, 910),
('tst_aso_titre', 'ASO Titre', 'blood', 'pathology', NULL, 0, 0, 0, 920),
('tst_homocysteine', 'Homocysteine', 'blood', 'pathology', NULL, 0, 0, 0, 930),
('tst_ana', 'ANA', 'blood', 'pathology', NULL, 0, 0, 0, 940),
('tst_sodium_na', 'Sodium (Na+)', 'blood', 'pathology', NULL, 0, 0, 0, 950),
('tst_potassium_k', 'Potassium (K+)', 'blood', 'pathology', NULL, 0, 0, 0, 960),
('tst_creatinine', 'Creatinine', 'blood', 'pathology', NULL, 0, 0, 0, 970),
('tst_urea', 'Urea', 'blood', 'pathology', NULL, 0, 0, 0, 980),
('tst_crp', 'CRP', 'blood', 'pathology', NULL, 0, 1, 0, 990),
('tst_tsh', 'TSH', 'blood', 'pathology', NULL, 0, 1, 0, 1000),
('tst_thyroid_profile', 'Thyroid Profile', 'blood', 'pathology', NULL, 0, 0, 0, 1010),
('tst_typhoid', 'Typhoid', 'blood', 'pathology', NULL, 0, 0, 0, 1020),
('tst_viral_marker', 'Viral Marker', 'blood', 'pathology', NULL, 0, 0, 0, 1030),
('tst_scrub_typhus', 'Scrub Typhus', 'blood', 'pathology', NULL, 0, 0, 0, 1040),
('tst_arthritis_profile_part_2', 'Arthritis Profile Part 2', 'blood', 'pathology', NULL, 0, 0, 0, 1050),
('tst_fasting_blood_sugar', 'Fasting Blood Sugar', 'blood', 'pathology', NULL, 0, 0, 0, 1060),
('tst_calcium', 'Calcium', 'blood', 'pathology', NULL, 0, 0, 0, 1070),
('tst_ncv', 'NCV', 'neuro', 'neuro', NULL, 0, 1, 0, 1080),
('tst_emg', 'EMG', 'neuro', 'neuro', NULL, 0, 1, 0, 1090),
('tst_eeg', 'EEG', 'neuro', 'neuro', NULL, 0, 1, 0, 1100),
('tst_ecg', 'ECG', 'neuro', 'pathology', NULL, 0, 0, 0, 1110),
('tst_usg_whole_abdomen', 'USG Whole Abdomen', 'usg', 'usg', NULL, 0, 1, 0, 1120),
('tst_usg_carotid_doppler', 'USG Carotid Doppler', 'usg', 'usg', NULL, 0, 1, 0, 1130),
('tst_usg_lower_limb', 'USG Lower Limb', 'usg', 'usg', NULL, 1, 1, 0, 1140),
('tst_usg_upper_limb', 'USG Upper Limb', 'usg', 'usg', NULL, 1, 0, 0, 1150);

-- Each test on a department task: [{testId, name, side, amount}].
ALTER TABLE tasks ADD COLUMN items TEXT;

-- Lotus Diagnostic invoice for the tests of a visit, made with the visit bill.
CREATE TABLE lab_invoices (
  id             TEXT PRIMARY KEY,
  number         TEXT NOT NULL UNIQUE,        -- LD/26-27/0001
  bill_id        TEXT NOT NULL REFERENCES bills(id),
  appointment_id TEXT NOT NULL REFERENCES appointments(id),
  patient_id     TEXT NOT NULL REFERENCES patients(id),
  date           TEXT NOT NULL,
  lines          TEXT NOT NULL,               -- JSON [{name, sac, gstRate, amount, taxable, cgst, sgst}]
  taxable        REAL NOT NULL,
  cgst           REAL NOT NULL,
  sgst           REAL NOT NULL,
  total          INTEGER NOT NULL,
  doctor_name    TEXT,
  status         TEXT NOT NULL DEFAULT 'paid', -- paid, cancelled
  share_token    TEXT NOT NULL,
  created_by     TEXT REFERENCES users(id),
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_lab_invoices_date ON lab_invoices(date);
CREATE UNIQUE INDEX idx_lab_invoices_bill ON lab_invoices(bill_id);

-- A request to collect money by QR: the clinic's own UPI (confirmed by staff)
-- or a Razorpay QR (confirmed by Razorpay).
CREATE TABLE collect_requests (
  id           TEXT PRIMARY KEY,
  purpose      TEXT NOT NULL,                 -- visit, pharmacy
  ref_id       TEXT,                          -- appointment id for visits
  amount       INTEGER NOT NULL,              -- rupees
  method       TEXT NOT NULL,                 -- upi_own, razorpay_qr
  provider_id  TEXT,                          -- Razorpay QR id
  image_url    TEXT,
  status       TEXT NOT NULL DEFAULT 'open',  -- open, paid, cancelled, used
  utr          TEXT,
  payment_id   TEXT,
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL,
  paid_at      TEXT
);
CREATE INDEX idx_collect_provider ON collect_requests(provider_id);

ALTER TABLE bills ADD COLUMN pay_ref TEXT;      -- UTR / card approval / Razorpay id
ALTER TABLE pharmacy_sales ADD COLUMN pay_ref TEXT;

INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('lotus',
 '{"name":"Lotus Diagnostic","tagline":"Unit in DSP Neuro Centre","address":"Near Sushila Hospital, Rampur Road, New I.T.I. Road, Haldwani, Nainital, Uttarakhand","phone":"917055595111","phone2":"919410138690","gstin":"","stateCode":"05","stateName":"Uttarakhand","terms":"Clinical correlation is essential for final diagnosis. Not for medico-legal cases."}',
 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('payments',
 '{"upiId":"","upiName":"DSP Neuro Center","razorpayQr":false}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- Technicians also get the new imaging departments.
UPDATE users SET departments = '["triage","xray","ct","mri","usg","neuro"]' WHERE role = 'staff' AND staff_type = 'technician' AND departments = '["triage","xray","neuro"]';
