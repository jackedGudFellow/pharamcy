// Sample catalog and store layout used on first launch.
// Prices are in Iraqi dinar (IQD). All data is demo data.

export const LAYOUT = {
  room: { width: 18, depth: 13 },
  units: [
    { id: 'A', name: 'Pain & Fever', nameAr: 'المسكنات وخافضات الحرارة', type: 'shelf', x: -5.2, z: -5.9, rot: 0, width: 3.2, levels: 5, slots: 6, color: '#2f7bf6' },
    { id: 'B', name: 'Antibiotics', nameAr: 'المضادات الحيوية', type: 'shelf', x: -1.6, z: -5.9, rot: 0, width: 3.2, levels: 5, slots: 6, color: '#e2574c' },
    { id: 'C', name: 'Chronic Care', nameAr: 'الأمراض المزمنة', type: 'shelf', x: 2.0, z: -5.9, rot: 0, width: 3.2, levels: 5, slots: 6, color: '#8b5cf6' },
    { id: 'F', name: 'Fridge 2–8°C', nameAr: 'الثلاجة ٢–٨ م', type: 'fridge', x: 5.9, z: -5.8, rot: 0, width: 1.6, levels: 4, slots: 3, color: '#0ea5b7' },
    { id: 'D', name: 'Cold, Allergy & Stomach', nameAr: 'الزكام والحساسية والمعدة', type: 'shelf', x: -8.4, z: -0.6, rot: Math.PI / 2, width: 3.6, levels: 5, slots: 6, color: '#16a34a' },
    { id: 'E', name: 'Vitamins & Skin', nameAr: 'الفيتامينات والعناية بالبشرة', type: 'shelf', x: 8.4, z: -0.6, rot: -Math.PI / 2, width: 3.6, levels: 5, slots: 6, color: '#f59e0b' },
    { id: 'G', name: 'Island · OTC', nameAr: 'الجزيرة · بدون وصفة', type: 'gondola', x: 0, z: 2.6, rot: 0, width: 4, levels: 4, slots: 7, color: '#db2777' },
    { id: 'H', name: 'Baby & Mother', nameAr: 'الأم والطفل', type: 'shelf', x: -8.4, z: 3.6, rot: Math.PI / 2, width: 2.8, levels: 5, slots: 5, color: '#ec4899' },
    { id: 'I', name: 'Eye, Ear & Personal Care', nameAr: 'العين والأذن والعناية الشخصية', type: 'shelf', x: 8.4, z: 3.6, rot: -Math.PI / 2, width: 2.8, levels: 5, slots: 5, color: '#0891b2' },
    { id: 'J', name: 'First Aid', nameAr: 'الإسعافات الأولية', type: 'gondola', x: -5.2, z: 2.6, rot: 0, width: 2.6, levels: 4, slots: 5, color: '#ef4444' },
    { id: 'K', name: 'Diabetes Care', nameAr: 'مستلزمات السكري', type: 'gondola', x: 6.0, z: 2.6, rot: 0, width: 2.2, levels: 4, slots: 4, color: '#6366f1' },
  ],
  counter: { x: -0.6, z: -2.6, width: 8, depth: 0.8 },
  entrance: { x: 0, z: 6.5 },
};

const SUP_BY_CAT = { Pain: 's1', Heart: 's2', Diabetes: 's2', Antibiotic: 's3', Stomach: 's1', Allergy: 's4', Cold: 's4', Respiratory: 's3', Vitamins: 's4', Skin: 's1', 'First aid': 's4', Baby: 's4', Eye: 's3', Personal: 's1', 'Diabetes care': 's2', Antiviral: 's3', Antifungal: 's3', Thyroid: 's2' };
const d = (o) => ({
  minStock: 5, rx: false, fridge: false, batch: 'B' + String(Math.abs(hash(o.id))).slice(0, 5), supplierId: SUP_BY_CAT[o.category] || 's1', ...o,
});

export function sampleSuppliers() {
  return [
    { id: 's1', name: 'Al-Rafidain Pharma', phone: '0770 123 4567' },
    { id: 's2', name: 'Baghdad Medical Supplies', phone: '0780 222 3344' },
    { id: 's3', name: 'Kimadia', phone: '0750 900 1122' },
    { id: 's4', name: 'Pioneer Drug Store', phone: '0771 555 7788' },
  ];
}

// A few regular customers, some with an open "pay later" balance.
export function sampleCustomers(sales) {
  const customers = [
    { id: 'c1', name: 'Hassan Ali', phone: '0770 111 2233', notes: 'Monthly refill', createdAt: inDays(-90) },
    { id: 'c2', name: 'Zainab Kareem', phone: '0781 444 5566', notes: '', createdAt: inDays(-40) },
    { id: 'c3', name: 'Omar Saad', phone: '0750 777 8899', notes: 'Pays at the end of the month', createdAt: inDays(-20) },
  ];
  const ledger = [];
  const pick = sales.filter((s) => s.items.length).slice(-40);
  [[0, 'c1'], [6, 'c3'], [12, 'c1'], [20, 'c2'], [27, 'c3']].forEach(([i, cid], k) => {
    const s = pick[i]; if (!s) return;
    s.customerId = cid;
    if (k !== 3) { s.credit = s.total; ledger.push({ id: 'L' + k, at: s.at, customerId: cid, type: 'credit', amount: s.total, ref: s.id }); }
  });
  ledger.push({ id: 'Lp1', at: new Date().toISOString(), customerId: 'c1', type: 'payment', amount: -5000 });
  return { customers, ledger };
}

function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }

function inDays(n) {
  const t = new Date(); t.setDate(t.getDate() + n); return t.toISOString().slice(0, 10);
}

export function sampleDrugs() {
  return [
    d({ id: 'd01', name: 'Panadol 500mg', nameAr: 'بنادول ٥٠٠ ملغ', generic: 'Paracetamol', ingredientKey: 'paracetamol', barcode: '6281001100015', category: 'Pain', form: 'box', color: '#1d4ed8', cost: 1750, price: 2500, qty: 64, expiry: inDays(420), batches: [{ id: 'b1', batch: 'PN2405', expiry: inDays(75), qty: 14 }, { id: 'b2', batch: 'PN2511', expiry: inDays(420), qty: 50 }], loc: { unit: 'A', level: 3, slot: 0 } }),
    d({ id: 'd02', name: 'Panadol Extra', nameAr: 'بنادول اكسترا', generic: 'Paracetamol + Caffeine', ingredientKey: 'paracetamol', barcode: '6281001100022', category: 'Pain', form: 'box', color: '#dc2626', cost: 2250, price: 3250, qty: 0, expiry: inDays(300), loc: { unit: 'A', level: 3, slot: 1 } }),
    d({ id: 'd03', name: 'Adol 500mg', nameAr: 'أدول ٥٠٠ ملغ', generic: 'Paracetamol', ingredientKey: 'paracetamol', barcode: '6291100200103', category: 'Pain', form: 'box', color: '#0891b2', cost: 1250, price: 2000, qty: 38, expiry: inDays(510), loc: { unit: 'A', level: 3, slot: 2 } }),
    d({ id: 'd04', name: 'Brufen 400mg', nameAr: 'بروفين ٤٠٠ ملغ', generic: 'Ibuprofen', ingredientKey: 'ibuprofen', barcode: '5000456012345', category: 'Pain', form: 'box', color: '#be185d', cost: 2000, price: 3000, qty: 27, expiry: inDays(250), loc: { unit: 'A', level: 2, slot: 0 } }),
    d({ id: 'd05', name: 'Brufen Syrup 100ml', nameAr: 'شراب بروفين', generic: 'Ibuprofen', ingredientKey: 'ibuprofen', barcode: '5000456012352', category: 'Pain', form: 'bottle', color: '#f97316', cost: 2500, price: 3750, qty: 9, expiry: inDays(40), loc: { unit: 'A', level: 2, slot: 1 } }),
    d({ id: 'd06', name: 'Voltaren 50mg', nameAr: 'فولتارين ٥٠ ملغ', generic: 'Diclofenac', ingredientKey: 'diclofenac', barcode: '7613421012340', category: 'Pain', form: 'box', color: '#15803d', cost: 3000, price: 4500, qty: 22, expiry: inDays(380), loc: { unit: 'A', level: 2, slot: 3 } }),
    d({ id: 'd07', name: 'Voltaren Emulgel', nameAr: 'فولتارين جل', generic: 'Diclofenac', ingredientKey: 'diclofenac', barcode: '7613421012357', category: 'Pain', form: 'tube', color: '#16a34a', cost: 4500, price: 6500, qty: 14, expiry: inDays(600), loc: { unit: 'A', level: 1, slot: 0 } }),
    d({ id: 'd08', name: 'Aspirin Protect 100', nameAr: 'أسبرين بروتكت ١٠٠', generic: 'Aspirin', ingredientKey: 'aspirin', barcode: '4008500120013', category: 'Heart', form: 'box', color: '#16a34a', cost: 2500, price: 3500, qty: 31, expiry: inDays(700), loc: { unit: 'C', level: 3, slot: 4 } }),

    d({ id: 'd09', name: 'Augmentin 1g', nameAr: 'أوگمنتين ١ غم', generic: 'Amoxicillin + Clavulanate', ingredientKey: 'amoxiclav', barcode: '5000123456789', category: 'Antibiotic', form: 'box', color: '#7c3aed', cost: 7000, price: 9500, qty: 18, expiry: inDays(200), batches: [{ id: 'b1', batch: 'AG118', expiry: inDays(45), qty: 6 }, { id: 'b2', batch: 'AG207', expiry: inDays(200), qty: 12 }], rx: true, loc: { unit: 'B', level: 3, slot: 0 } }),
    d({ id: 'd10', name: 'Amoxil 500mg', nameAr: 'أموكسيل ٥٠٠ ملغ', generic: 'Amoxicillin', ingredientKey: 'amoxicillin', barcode: '5000123456796', category: 'Antibiotic', form: 'box', color: '#ca8a04', cost: 3000, price: 4250, qty: 4, expiry: inDays(150), rx: true, loc: { unit: 'B', level: 3, slot: 1 } }),
    d({ id: 'd11', name: 'Ciprobay 500mg', nameAr: 'سيبروباي ٥٠٠ ملغ', generic: 'Ciprofloxacin', ingredientKey: 'ciprofloxacin', barcode: '4008500130012', category: 'Antibiotic', form: 'box', color: '#0f766e', cost: 6000, price: 8500, qty: 11, expiry: inDays(330), rx: true, loc: { unit: 'B', level: 2, slot: 0 } }),
    d({ id: 'd12', name: 'Flagyl 500mg', nameAr: 'فلاجيل ٥٠٠ ملغ', generic: 'Metronidazole', ingredientKey: 'metronidazole', barcode: '3400930000116', category: 'Antibiotic', form: 'box', color: '#e11d48', cost: 2000, price: 3000, qty: 24, expiry: inDays(25), rx: true, loc: { unit: 'B', level: 2, slot: 2 } }),
    d({ id: 'd13', name: 'Zithromax 500mg', nameAr: 'زيثروماكس ٥٠٠ ملغ', generic: 'Azithromycin', ingredientKey: 'azithromycin', barcode: '5415062300012', category: 'Antibiotic', form: 'box', color: '#2563eb', cost: 8000, price: 11000, qty: 7, expiry: inDays(260), rx: true, loc: { unit: 'B', level: 1, slot: 0 } }),
    d({ id: 'd14', name: 'Klacid 500mg', nameAr: 'كلاسيد ٥٠٠ ملغ', generic: 'Clarithromycin', ingredientKey: 'clarithromycin', barcode: '8901234500019', category: 'Antibiotic', form: 'box', color: '#facc15', cost: 9000, price: 12500, qty: 6, expiry: inDays(410), rx: true, loc: { unit: 'B', level: 1, slot: 2 } }),

    d({ id: 'd15', name: 'Glucophage 850mg', nameAr: 'گلوكوفاج ٨٥٠ ملغ', generic: 'Metformin', ingredientKey: 'metformin', barcode: '3400935000017', category: 'Diabetes', form: 'box', color: '#0284c7', cost: 2500, price: 3500, qty: 45, expiry: inDays(540), rx: true, loc: { unit: 'C', level: 3, slot: 0 } }),
    d({ id: 'd16', name: 'Amaryl 2mg', nameAr: 'أماريل ٢ ملغ', generic: 'Glimepiride', ingredientKey: 'glimepiride', barcode: '3400935000024', category: 'Diabetes', form: 'box', color: '#65a30d', cost: 5000, price: 7000, qty: 16, expiry: inDays(365), rx: true, loc: { unit: 'C', level: 3, slot: 1 } }),
    d({ id: 'd17', name: 'Concor 5mg', nameAr: 'كونكور ٥ ملغ', generic: 'Bisoprolol', ingredientKey: 'bisoprolol', barcode: '4054839000015', category: 'Heart', form: 'box', color: '#9333ea', cost: 4000, price: 5500, qty: 20, expiry: inDays(480), rx: true, loc: { unit: 'C', level: 2, slot: 0 } }),
    d({ id: 'd18', name: 'Lipitor 20mg', nameAr: 'ليبيتور ٢٠ ملغ', generic: 'Atorvastatin', ingredientKey: 'atorvastatin', barcode: '5415062300029', category: 'Heart', form: 'box', color: '#1e40af', cost: 9500, price: 13000, qty: 12, expiry: inDays(390), rx: true, loc: { unit: 'C', level: 2, slot: 2 } }),
    d({ id: 'd19', name: 'Norvasc 5mg', nameAr: 'نورفاسك ٥ ملغ', generic: 'Amlodipine', ingredientKey: 'amlodipine', barcode: '5415062300036', category: 'Heart', form: 'box', color: '#0d9488', cost: 6000, price: 8000, qty: 3, expiry: inDays(275), rx: true, loc: { unit: 'C', level: 1, slot: 0 } }),
    d({ id: 'd20', name: 'Marevan 5mg', nameAr: 'ماريفان ٥ ملغ', generic: 'Warfarin', ingredientKey: 'warfarin', barcode: '7046260000017', category: 'Heart', form: 'bottle', color: '#db2777', cost: 3500, price: 5000, qty: 8, expiry: inDays(300), rx: true, loc: { unit: 'C', level: 1, slot: 2 } }),

    d({ id: 'd21', name: 'Lantus SoloStar', nameAr: 'لانتوس سولوستار', generic: 'Insulin glargine', ingredientKey: 'insulin-glargine', barcode: '3400935500012', category: 'Diabetes', form: 'pen', color: '#7c3aed', cost: 28000, price: 35000, qty: 10, expiry: inDays(120), rx: true, fridge: true, minStock: 4, loc: { unit: 'F', level: 2, slot: 0 } }),
    d({ id: 'd22', name: 'NovoRapid FlexPen', nameAr: 'نوفورابيد فليكس بن', generic: 'Insulin aspart', ingredientKey: 'insulin-aspart', barcode: '5702191000017', category: 'Diabetes', form: 'pen', color: '#ea580c', cost: 25000, price: 32000, qty: 2, expiry: inDays(90), rx: true, fridge: true, minStock: 4, loc: { unit: 'F', level: 2, slot: 1 } }),

    d({ id: 'd23', name: 'Nexium 40mg', nameAr: 'نيكسيوم ٤٠ ملغ', generic: 'Esomeprazole', ingredientKey: 'esomeprazole', barcode: '7310000000017', category: 'Stomach', form: 'box', color: '#a21caf', cost: 10000, price: 14000, qty: 15, expiry: inDays(450), loc: { unit: 'D', level: 3, slot: 0 } }),
    d({ id: 'd24', name: 'Losec 20mg', nameAr: 'لوسك ٢٠ ملغ', generic: 'Omeprazole', ingredientKey: 'omeprazole', barcode: '7310000000024', category: 'Stomach', form: 'box', color: '#be123c', cost: 5000, price: 7000, qty: 19, expiry: inDays(330), loc: { unit: 'D', level: 3, slot: 1 } }),
    d({ id: 'd25', name: 'Gaviscon Liquid', nameAr: 'گافيسكون شراب', generic: 'Sodium alginate', ingredientKey: 'alginate', barcode: '5000158100015', category: 'Stomach', form: 'bottle', color: '#059669', cost: 4000, price: 6000, qty: 13, expiry: inDays(220), loc: { unit: 'D', level: 2, slot: 0 } }),
    d({ id: 'd26', name: 'Zyrtec 10mg', nameAr: 'زيرتك ١٠ ملغ', generic: 'Cetirizine', ingredientKey: 'cetirizine', barcode: '5410000000012', category: 'Allergy', form: 'box', color: '#4f46e5', cost: 3000, price: 4500, qty: 26, expiry: inDays(560), loc: { unit: 'D', level: 2, slot: 2 } }),
    d({ id: 'd27', name: 'Claritine 10mg', nameAr: 'كلاريتين ١٠ ملغ', generic: 'Loratadine', ingredientKey: 'loratadine', barcode: '5410000000029', category: 'Allergy', form: 'box', color: '#0ea5e9', cost: 2750, price: 4000, qty: 17, expiry: inDays(410), loc: { unit: 'D', level: 2, slot: 3 } }),
    d({ id: 'd28', name: 'Otrivin Nasal Spray', nameAr: 'أوتريفين بخاخ أنف', generic: 'Xylometazoline', ingredientKey: 'xylometazoline', barcode: '7613421000019', category: 'Cold', form: 'spray', color: '#0284c7', cost: 2500, price: 3750, qty: 21, expiry: inDays(380), loc: { unit: 'D', level: 1, slot: 0 } }),
    d({ id: 'd29', name: 'Prospan Syrup', nameAr: 'شراب بروسبان', generic: 'Ivy leaf extract', ingredientKey: 'ivy', barcode: '4020240000015', category: 'Cold', form: 'bottle', color: '#16a34a', cost: 5000, price: 7500, qty: 12, expiry: inDays(18), loc: { unit: 'D', level: 1, slot: 2 } }),
    d({ id: 'd30', name: 'Ventolin Inhaler', nameAr: 'بخاخ فنتولين', generic: 'Salbutamol', ingredientKey: 'salbutamol', barcode: '5000123000016', category: 'Respiratory', form: 'inhaler', color: '#2563eb', cost: 4500, price: 6500, qty: 9, expiry: inDays(260), rx: true, loc: { unit: 'D', level: 0, slot: 0 } }),

    d({ id: 'd31', name: 'Centrum Adults', nameAr: 'سنتروم للبالغين', generic: 'Multivitamin', ingredientKey: 'multivitamin', barcode: '3004620000011', category: 'Vitamins', form: 'bottle', color: '#7c2d12', cost: 14000, price: 19000, qty: 8, expiry: inDays(640), loc: { unit: 'E', level: 3, slot: 0 } }),
    d({ id: 'd32', name: 'Vitamin C 1000 Effervescent', nameAr: 'فيتامين سي ١٠٠٠ فوار', generic: 'Ascorbic acid', ingredientKey: 'vitamin-c', barcode: '4008500140011', category: 'Vitamins', form: 'tube', color: '#f97316', cost: 2500, price: 4000, qty: 33, expiry: inDays(500), loc: { unit: 'E', level: 3, slot: 2 } }),
    d({ id: 'd33', name: 'Fucidin Cream 2%', nameAr: 'كريم فيوسيدين', generic: 'Fusidic acid', ingredientKey: 'fusidic-acid', barcode: '5701943000014', category: 'Skin', form: 'tube', color: '#dc2626', cost: 4000, price: 6000, qty: 15, expiry: inDays(350), loc: { unit: 'E', level: 2, slot: 0 } }),
    d({ id: 'd34', name: 'Strepsils Honey & Lemon', nameAr: 'ستربسلز عسل وليمون', generic: 'Amylmetacresol', ingredientKey: 'amylmetacresol', barcode: '5000158062016', category: 'Cold', form: 'blister', color: '#eab308', cost: 2000, price: 3000, qty: 40, expiry: inDays(460), batches: [{ id: 'b0', batch: 'ST0925', expiry: inDays(-12), qty: 6 }, { id: 'b1', batch: 'ST2603', expiry: inDays(460), qty: 34 }], loc: { unit: 'G', level: 2, slot: 1 } }),
    d({ id: 'd35', name: 'Bepanthen Ointment', nameAr: 'مرهم بيبانثين', generic: 'Dexpanthenol', ingredientKey: 'dexpanthenol', barcode: '4008500150010', category: 'Skin', form: 'tube', color: '#0f766e', cost: 5000, price: 7500, qty: 11, expiry: inDays(520), loc: { unit: 'G', level: 2, slot: 3 } }),
    d({ id: 'd36', name: 'Dettol Antiseptic', nameAr: 'ديتول مطهر', generic: 'Chloroxylenol', ingredientKey: 'chloroxylenol', barcode: '6281006400018', category: 'First aid', form: 'bottle', color: '#166534', cost: 3500, price: 5000, qty: 18, expiry: inDays(900), loc: { unit: 'G', level: 1, slot: 0 } }),
    ...extraDrugs(),
  ];
}

// ---------- the bigger catalogue ----------
// [name, Arabic name, active ingredient, package form, category, cost IQD, flags: r = prescription, f = fridge]
const EXTRA = {
  A: [
    ['Solpadeine', 'سولبادين', 'Paracetamol + Codeine', 'box', 'Pain', 3500, 'r'],
    ['Panadol Night', 'بنادول نايت', 'Paracetamol + Diphenhydramine', 'box', 'Pain', 2750],
    ['Adol Syrup 120mg', 'شراب أدول ١٢٠', 'Paracetamol', 'bottle', 'Pain', 1500],
    ['Ponstan 500mg', 'بونستان ٥٠٠ ملغ', 'Mefenamic acid', 'box', 'Pain', 2500],
    ['Celebrex 200mg', 'سيليبركس ٢٠٠ ملغ', 'Celecoxib', 'box', 'Pain', 9000, 'r'],
    ['Arcoxia 90mg', 'أركوكسيا ٩٠ ملغ', 'Etoricoxib', 'box', 'Pain', 10000, 'r'],
    ['Feldene Gel', 'فيلدين جل', 'Piroxicam', 'tube', 'Pain', 3500],
    ['Deep Heat Rub', 'ديب هيت', 'Methyl salicylate', 'tube', 'Pain', 3000],
    ['Moov Spray', 'موف بخاخ', 'Methyl salicylate', 'spray', 'Pain', 4000],
    ['Tramal 50mg', 'ترامال ٥٠ ملغ', 'Tramadol', 'box', 'Pain', 4500, 'r'],
    ['Nurofen Express', 'نوروفين إكسبرس', 'Ibuprofen', 'blister', 'Pain', 3000],
    ['Profinal 400mg', 'بروفينال ٤٠٠ ملغ', 'Ibuprofen', 'box', 'Pain', 1750],
    ['Cafergot', 'كافيرجوت', 'Ergotamine + Caffeine', 'box', 'Pain', 4000, 'r'],
    ['Fevadol 500mg', 'فيفادول ٥٠٠ ملغ', 'Paracetamol', 'blister', 'Pain', 1250],
  ],
  B: [
    ['Suprax 400mg', 'سوبراكس ٤٠٠ ملغ', 'Cefixime', 'box', 'Antibiotic', 9000, 'r'],
    ['Zinnat 500mg', 'زينات ٥٠٠ ملغ', 'Cefuroxime', 'box', 'Antibiotic', 10000, 'r'],
    ['Keflex 500mg', 'كيفلكس ٥٠٠ ملغ', 'Cephalexin', 'box', 'Antibiotic', 4500, 'r'],
    ['Augmentin Syrup 457', 'شراب أوگمنتين ٤٥٧', 'Amoxicillin + Clavulanate', 'bottle', 'Antibiotic', 6500, 'r'],
    ['Zithromax Suspension', 'معلق زيثروماكس', 'Azithromycin', 'bottle', 'Antibiotic', 7500, 'r'],
    ['Doxycycline 100mg', 'دوكسيسايكلين ١٠٠ ملغ', 'Doxycycline', 'box', 'Antibiotic', 3000, 'r'],
    ['Bactrim Forte', 'باكتريم فورت', 'Sulfamethoxazole + Trimethoprim', 'box', 'Antibiotic', 2500, 'r'],
    ['Tavanic 500mg', 'تافانيك ٥٠٠ ملغ', 'Levofloxacin', 'box', 'Antibiotic', 11000, 'r'],
    ['Dalacin C 300mg', 'دالاسين سي ٣٠٠ ملغ', 'Clindamycin', 'box', 'Antibiotic', 9500, 'r'],
    ['Macrodantin 100mg', 'ماكرودانتين ١٠٠ ملغ', 'Nitrofurantoin', 'box', 'Antibiotic', 5000, 'r'],
    ['Diflucan 150mg', 'ديفلوكان ١٥٠ ملغ', 'Fluconazole', 'blister', 'Antifungal', 5500, 'r'],
    ['Zovirax 400mg', 'زوفيراكس ٤٠٠ ملغ', 'Aciclovir', 'box', 'Antiviral', 8000, 'r'],
    ['Tamiflu 75mg', 'تاميفلو ٧٥ ملغ', 'Oseltamivir', 'box', 'Antiviral', 16000, 'r'],
  ],
  C: [
    ['Januvia 100mg', 'جانوفيا ١٠٠ ملغ', 'Sitagliptin', 'box', 'Diabetes', 22000, 'r'],
    ['Janumet 50/1000', 'جانوميت ٥٠/١٠٠٠', 'Sitagliptin + Metformin', 'box', 'Diabetes', 24000, 'r'],
    ['Diamicron MR 60mg', 'دياميكرون ٦٠ ملغ', 'Gliclazide', 'box', 'Diabetes', 6000, 'r'],
    ['Jardiance 10mg', 'جارديانس ١٠ ملغ', 'Empagliflozin', 'box', 'Diabetes', 26000, 'r'],
    ['Coversyl 5mg', 'كوفرسيل ٥ ملغ', 'Perindopril', 'box', 'Heart', 7000, 'r'],
    ['Diovan 160mg', 'ديوفان ١٦٠ ملغ', 'Valsartan', 'box', 'Heart', 12000, 'r'],
    ['Exforge 5/160', 'إكسفورج ٥/١٦٠', 'Amlodipine + Valsartan', 'box', 'Heart', 15000, 'r'],
    ['Crestor 10mg', 'كريستور ١٠ ملغ', 'Rosuvastatin', 'box', 'Heart', 13000, 'r'],
    ['Plavix 75mg', 'بلافيكس ٧٥ ملغ', 'Clopidogrel', 'box', 'Heart', 14000, 'r'],
    ['Lasix 40mg', 'لازكس ٤٠ ملغ', 'Furosemide', 'box', 'Heart', 2000, 'r'],
    ['Eltroxin 100mcg', 'إلتروكسين ١٠٠', 'Levothyroxine', 'bottle', 'Thyroid', 3000, 'r'],
    ['Tenormin 50mg', 'تينورمين ٥٠ ملغ', 'Atenolol', 'box', 'Heart', 3500, 'r'],
    ['Zocor 20mg', 'زوكور ٢٠ ملغ', 'Simvastatin', 'box', 'Heart', 6000, 'r'],
    ['Xarelto 20mg', 'زاريلتو ٢٠ ملغ', 'Rivaroxaban', 'box', 'Heart', 35000, 'r'],
    ['Aldactone 25mg', 'ألداكتون ٢٥ ملغ', 'Spironolactone', 'box', 'Heart', 4000, 'r'],
  ],
  F: [
    ['Levemir FlexPen', 'ليفيمير فليكس بن', 'Insulin detemir', 'pen', 'Diabetes', 30000, 'rf'],
    ['Mixtard 30 Penfill', 'ميكستارد ٣٠', 'Insulin isophane + soluble', 'pen', 'Diabetes', 22000, 'rf'],
    ['Ozempic 1mg', 'أوزمبيك ١ ملغ', 'Semaglutide', 'pen', 'Diabetes', 95000, 'rf'],
    ['Trulicity 1.5mg', 'تروليسيتي ١٫٥', 'Dulaglutide', 'pen', 'Diabetes', 85000, 'rf'],
    ['Victoza', 'فيكتوزا', 'Liraglutide', 'pen', 'Diabetes', 70000, 'rf'],
    ['Humulin N Vial', 'هيومولين إن فيال', 'Insulin isophane', 'bottle', 'Diabetes', 15000, 'rf'],
    ['Insulatard Vial', 'إنسولاتارد فيال', 'Insulin isophane', 'bottle', 'Diabetes', 14000, 'rf'],
    ['Engerix-B Vaccine', 'لقاح إنجيريكس بي', 'Hepatitis B vaccine', 'box', 'Vitamins', 18000, 'rf'],
  ],
  D: [
    ['Telfast 180mg', 'تلفاست ١٨٠ ملغ', 'Fexofenadine', 'box', 'Allergy', 6000],
    ['Aerius 5mg', 'إيريوس ٥ ملغ', 'Desloratadine', 'box', 'Allergy', 5500],
    ['Aerius Syrup', 'شراب إيريوس', 'Desloratadine', 'bottle', 'Allergy', 6000],
    ['Actifed Syrup', 'شراب أكتيفيد', 'Triprolidine + Pseudoephedrine', 'bottle', 'Cold', 3500],
    ['Panadol Cold & Flu', 'بنادول كولد آند فلو', 'Paracetamol + Pseudoephedrine', 'box', 'Cold', 3000],
    ['Night Nurse', 'نايت نيرس', 'Paracetamol + Promethazine', 'bottle', 'Cold', 5500],
    ['Mucosolvan Syrup', 'شراب ميوكوسولفان', 'Ambroxol', 'bottle', 'Cold', 3500],
    ['Bisolvon Syrup', 'شراب بيسولفون', 'Bromhexine', 'bottle', 'Cold', 3000],
    ['Flixonase Nasal Spray', 'بخاخ فليكسونيز', 'Fluticasone', 'spray', 'Allergy', 9000, 'r'],
    ['Nasonex Nasal Spray', 'بخاخ نازونكس', 'Mometasone', 'spray', 'Allergy', 11000, 'r'],
    ['Symbicort Turbuhaler', 'سيمبيكورت', 'Budesonide + Formoterol', 'inhaler', 'Respiratory', 24000, 'r'],
    ['Seretide Diskus', 'سيريتايد', 'Fluticasone + Salmeterol', 'inhaler', 'Respiratory', 26000, 'r'],
    ['Pulmicort Inhaler', 'بلميكورت', 'Budesonide', 'inhaler', 'Respiratory', 15000, 'r'],
    ['Imodium 2mg', 'إيموديوم ٢ ملغ', 'Loperamide', 'blister', 'Stomach', 2500],
    ['Buscopan 10mg', 'بوسكوبان ١٠ ملغ', 'Hyoscine butylbromide', 'box', 'Stomach', 3000],
    ['Motilium 10mg', 'موتيليوم ١٠ ملغ', 'Domperidone', 'box', 'Stomach', 3500],
    ['Duphalac Syrup', 'شراب دوفالاك', 'Lactulose', 'bottle', 'Stomach', 5000],
    ['Smecta Sachets', 'سمكتا أكياس', 'Diosmectite', 'box', 'Stomach', 4000],
    ['Rennie Chewable', 'ريني للمضغ', 'Calcium carbonate', 'blister', 'Stomach', 2000],
    ['Pariet 20mg', 'باريت ٢٠ ملغ', 'Rabeprazole', 'box', 'Stomach', 11000],
    ['Dulcolax 5mg', 'دولكولاكس ٥ ملغ', 'Bisacodyl', 'blister', 'Stomach', 2000],
    ['Hydralyte ORS', 'هيدرالايت محلول', 'Oral rehydration salts', 'box', 'Stomach', 2500],
  ],
  E: [
    ['Supradyn Effervescent', 'سوبرادين فوار', 'Multivitamin', 'tube', 'Vitamins', 6000],
    ['Pharmaton Capsules', 'فارماتون', 'Ginseng + Multivitamin', 'box', 'Vitamins', 13000],
    ['Omega-3 1000mg', 'أوميغا ٣', 'Fish oil', 'bottle', 'Vitamins', 9000],
    ['Vitamin D3 50,000 IU', 'فيتامين د٣ ٥٠ ألف', 'Cholecalciferol', 'box', 'Vitamins', 4000],
    ['Feroglobin B12', 'فيروغلوبين', 'Iron + B12', 'box', 'Vitamins', 8000],
    ['Folic Acid 5mg', 'حمض الفوليك ٥ ملغ', 'Folic acid', 'box', 'Vitamins', 1500],
    ['Caltrate 600 + D3', 'كالتريت ٦٠٠', 'Calcium + Vitamin D', 'bottle', 'Vitamins', 10000],
    ['Zinc Effervescent', 'زنك فوار', 'Zinc', 'tube', 'Vitamins', 3500],
    ['Biotin 10,000mcg', 'بيوتين', 'Biotin', 'bottle', 'Vitamins', 8500],
    ['Magnesium 375mg', 'مغنيسيوم ٣٧٥', 'Magnesium', 'tube', 'Vitamins', 4500],
    ['Daktarin Cream', 'كريم داكتارين', 'Miconazole', 'tube', 'Skin', 3500],
    ['Canesten Cream', 'كريم كانستين', 'Clotrimazole', 'tube', 'Skin', 3500],
    ['Betnovate Cream', 'كريم بيتنوفيت', 'Betamethasone', 'tube', 'Skin', 3000, 'r'],
    ['Elocon Cream', 'كريم إيلوكون', 'Mometasone', 'tube', 'Skin', 6500, 'r'],
    ['Differin Gel', 'ديفرين جل', 'Adapalene', 'tube', 'Skin', 9000, 'r'],
    ['Bioderma Sunscreen SPF50', 'بيوديرما واقي شمس', 'Sunscreen', 'tube', 'Skin', 16000],
    ['Cetaphil Lotion', 'لوشن سيتافيل', 'Moisturiser', 'bottle', 'Skin', 12000],
    ['Eucerin Urea Cream', 'كريم يوسيرين يوريا', 'Urea', 'tube', 'Skin', 14000],
    ['Hydrocortisone 1%', 'هيدروكورتيزون ١٪', 'Hydrocortisone', 'tube', 'Skin', 2500],
  ],
  G: [
    ['Vicks VapoRub', 'فيكس فابوراب', 'Menthol + Camphor', 'tube', 'Cold', 3000],
    ['Halls Mentho-Lyptus', 'هولز', 'Menthol', 'blister', 'Cold', 1000],
    ['Strepsils Orange', 'ستربسلز برتقال', 'Amylmetacresol', 'blister', 'Cold', 2000],
    ['Gaviscon Tablets', 'أقراص گافيسكون', 'Sodium alginate', 'blister', 'Stomach', 3500],
    ['Eno Fruit Salt', 'فوار إينو', 'Sodium bicarbonate', 'box', 'Stomach', 1500],
    ['Vicks Inhaler', 'فيكس للاستنشاق', 'Levomenthol', 'inhaler', 'Cold', 2500],
    ['Blistex Lip Balm', 'بليستكس للشفاه', 'Lip balm', 'tube', 'Skin', 3000],
    ['Hand Sanitizer 250ml', 'معقم يدين', 'Ethanol', 'bottle', 'First aid', 2500],
    ['Sudocrem', 'سودوكريم', 'Zinc oxide', 'tube', 'Skin', 5000],
    ['Panadol Kids Syrup', 'شراب بنادول أطفال', 'Paracetamol', 'bottle', 'Pain', 2500],
    ['Otrivin Saline Spray', 'أوتريفين ملحي', 'Sodium chloride', 'spray', 'Cold', 3000],
    ['Fisherman\'s Friend', 'فيشرمانز فريند', 'Menthol', 'box', 'Cold', 1500],
  ],
  H: [
    ['Calpol Infant Suspension', 'كالبول للرضع', 'Paracetamol', 'bottle', 'Baby', 3000],
    ['Nurofen for Children', 'نوروفين للأطفال', 'Ibuprofen', 'bottle', 'Baby', 4000],
    ['Infacol Drops', 'نقط إنفاكول', 'Simeticone', 'bottle', 'Baby', 4500],
    ['Gripe Water', 'غريب ووتر', 'Dill oil + Sodium bicarbonate', 'bottle', 'Baby', 2500],
    ['Bepanthen Baby', 'بيبانثين للأطفال', 'Dexpanthenol', 'tube', 'Baby', 6000],
    ['Desitin Paste', 'ديسيتين', 'Zinc oxide', 'tube', 'Baby', 5500],
    ['Johnson\'s Baby Oil', 'زيت جونسون للأطفال', 'Mineral oil', 'bottle', 'Baby', 3500],
    ['Pregnacare Original', 'بريغناكير', 'Prenatal multivitamin', 'box', 'Baby', 14000],
    ['Elevit Pronatal', 'إليفيت', 'Prenatal multivitamin', 'box', 'Baby', 16000],
    ['Colief Drops', 'نقط كوليف', 'Lactase', 'bottle', 'Baby', 9000],
    ['Vi-De 3 Drops', 'نقط فيدي ٣', 'Vitamin D', 'bottle', 'Baby', 3500],
    ['Otrivin Baby Drops', 'أوتريفين للأطفال', 'Sodium chloride', 'spray', 'Baby', 2500],
    ['Mustela Stelatopia Cream', 'كريم موستيلا', 'Emollient', 'tube', 'Baby', 15000],
    ['Bonjela Teething Gel', 'بونجيلا للتسنين', 'Lidocaine', 'tube', 'Baby', 4000],
    ['Dioralyte Kids', 'ديورالايت للأطفال', 'Oral rehydration salts', 'box', 'Baby', 3000],
    ['Lansinoh Cream', 'كريم لانسينو', 'Lanolin', 'tube', 'Baby', 8000],
  ],
  I: [
    ['Systane Ultra Drops', 'قطرة سيستين ألترا', 'Lubricant eye drops', 'bottle', 'Eye', 7000],
    ['Visine Eye Drops', 'قطرة فيزين', 'Tetrahydrozoline', 'bottle', 'Eye', 4000],
    ['Tobradex Eye Drops', 'قطرة توبرادكس', 'Tobramycin + Dexamethasone', 'bottle', 'Eye', 8000, 'r'],
    ['Otosporin Ear Drops', 'قطرة أوتوسبورين', 'Neomycin + Polymyxin + Hydrocortisone', 'bottle', 'Eye', 5000, 'r'],
    ['Opti-Free Solution', 'محلول أوبتي فري', 'Contact lens solution', 'bottle', 'Eye', 9000],
    ['Listerine Cool Mint', 'ليسترين', 'Mouthwash', 'bottle', 'Personal', 4500],
    ['Sensodyne Repair', 'سنسوداين', 'Toothpaste', 'tube', 'Personal', 4000],
    ['Nizoral Shampoo', 'شامبو نيزورال', 'Ketoconazole', 'bottle', 'Personal', 9000],
    ['Selsun Blue', 'سيلسن بلو', 'Selenium sulfide', 'bottle', 'Personal', 7000],
    ['Vaseline Original', 'فازلين', 'Petroleum jelly', 'tube', 'Personal', 2000],
    ['Nivea Creme', 'كريم نيفيا', 'Moisturiser', 'tube', 'Personal', 3500],
    ['Vichy Deodorant', 'مزيل عرق فيشي', 'Deodorant', 'spray', 'Personal', 11000],
    ['Regaine 5% Spray', 'ريجين ٥٪', 'Minoxidil', 'spray', 'Personal', 22000],
    ['Waxsol Ear Drops', 'قطرة واكسول', 'Docusate sodium', 'bottle', 'Eye', 3500],
  ],
  J: [
    ['Band-Aid Plasters', 'لاصق بانداج', 'Adhesive plasters', 'box', 'First aid', 1500],
    ['Elastoplast Fabric', 'إيلاستوبلاست', 'Adhesive plasters', 'box', 'First aid', 2500],
    ['Betadine Solution', 'بيتادين', 'Povidone-iodine', 'bottle', 'First aid', 3000],
    ['Crepe Bandage 10cm', 'رباط ضاغط ١٠ سم', 'Bandage', 'box', 'First aid', 1500],
    ['Sterile Gauze Pads', 'شاش معقم', 'Gauze', 'box', 'First aid', 1000],
    ['Micropore Tape', 'لاصق ميكروبور', 'Surgical tape', 'box', 'First aid', 1500],
    ['Alcohol Swabs', 'مسحات كحول', 'Isopropyl alcohol', 'box', 'First aid', 1500],
    ['Saline 0.9% 500ml', 'محلول ملحي ٠٫٩٪', 'Sodium chloride', 'bottle', 'First aid', 2000],
    ['Burnshield Gel', 'جل بيرنشيلد للحروق', 'Burn gel', 'tube', 'First aid', 5000],
    ['Hydrogen Peroxide 3%', 'ماء أوكسجين ٣٪', 'Hydrogen peroxide', 'bottle', 'First aid', 1000],
    ['Instant Cold Pack', 'كمادة باردة', 'Cold pack', 'box', 'First aid', 2500],
    ['Savlon Antiseptic Cream', 'كريم سافلون', 'Cetrimide + Chlorhexidine', 'tube', 'First aid', 3000],
  ],
  K: [
    ['Accu-Chek Active Strips', 'شرائط أكيو-تشيك', 'Glucose test strips', 'box', 'Diabetes care', 14000],
    ['Accu-Chek Softclix Lancets', 'إبر أكيو-تشيك', 'Lancets', 'box', 'Diabetes care', 5000],
    ['OneTouch Select Strips', 'شرائط ون تاتش', 'Glucose test strips', 'box', 'Diabetes care', 13000],
    ['Accu-Chek Glucometer', 'جهاز أكيو-تشيك', 'Blood glucose meter', 'box', 'Diabetes care', 25000],
    ['BD Pen Needles 4mm', 'إبر قلم BD', 'Pen needles', 'box', 'Diabetes care', 9000],
    ['Dextro Energy Tablets', 'أقراص دكسترو', 'Glucose', 'blister', 'Diabetes care', 1500],
    ['Ketostix Strips', 'شرائط كيتوستكس', 'Ketone test strips', 'box', 'Diabetes care', 8000],
    ['Diabetic Foot Cream', 'كريم القدم السكري', 'Urea', 'tube', 'Diabetes care', 7000],
    ['Insulin Cooling Wallet', 'حافظة إنسولين مبردة', 'Cooling case', 'box', 'Diabetes care', 12000],
  ],
};

const PALETTE = ['#1d4ed8', '#0891b2', '#0f766e', '#16a34a', '#65a30d', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#9333ea', '#4f46e5', '#334155', '#be185d', '#0284c7', '#7c3aed', '#059669'];

// A valid EAN-13 starting with 628 for each generated drug.
function ean13(n) {
  const body = ('628' + String(n).padStart(9, '0')).slice(0, 12);
  const sum = body.split('').reduce((s, ch, i) => s + Number(ch) * (i % 2 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}

function extraDrugs() {
  let seed = 2026;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // Slots the original 36 drugs already use.
  const used = new Map();
  const base = [
    ['A', 3, 0], ['A', 3, 1], ['A', 3, 2], ['A', 2, 0], ['A', 2, 1], ['A', 2, 3], ['A', 1, 0], ['C', 3, 4], ['B', 3, 0], ['B', 3, 1], ['B', 2, 0], ['B', 2, 2], ['B', 1, 0], ['B', 1, 2],
    ['C', 3, 0], ['C', 3, 1], ['C', 2, 0], ['C', 2, 2], ['C', 1, 0], ['C', 1, 2], ['F', 2, 0], ['F', 2, 1], ['D', 3, 0], ['D', 3, 1], ['D', 2, 0], ['D', 2, 2], ['D', 2, 3], ['D', 1, 0], ['D', 1, 2], ['D', 0, 0],
    ['E', 3, 0], ['E', 3, 2], ['E', 2, 0], ['G', 2, 1], ['G', 2, 3], ['G', 1, 0],
  ];
  base.forEach(([u, l, s]) => used.set(`${u}-${l}-${s}`, 1));
  const out = []; let n = 37;
  for (const [unitId, list] of Object.entries(EXTRA)) {
    const u = LAYOUT.units.find((x) => x.id === unitId);
    // Fill from the top level down, using the emptiest slot each time.
    const slots = [];
    for (let l = u.levels - 1; l >= 0; l--) for (let s = 0; s < u.slots; s++) slots.push({ level: l, slot: s });
    for (const [name, nameAr, generic, form, category, cost, flags = ''] of list) {
      const spot = slots.reduce((best, x) => ((used.get(`${unitId}-${x.level}-${x.slot}`) || 0) < (used.get(`${unitId}-${best.level}-${best.slot}`) || 0) ? x : best), slots[0]);
      const k = `${unitId}-${spot.level}-${spot.slot}`; used.set(k, (used.get(k) || 0) + 1);
      const r = rnd();
      const qty = r < 0.07 ? 0 : r < 0.18 ? 1 + Math.floor(rnd() * 4) : 6 + Math.floor(rnd() * 55);
      const days = rnd() < 0.07 ? 15 + Math.floor(rnd() * 40) : 90 + Math.floor(rnd() * 700);
      const id = 'd' + String(n).padStart(3, '0');
      out.push(d({
        id, name, nameAr, generic, ingredientKey: generic.toLowerCase().split(/[+,]/)[0].trim().replace(/\s+/g, '-'),
        barcode: ean13(n * 7919), category, form, color: PALETTE[Math.floor(rnd() * PALETTE.length)],
        cost, price: Math.round((cost * (1.3 + rnd() * 0.25)) / 250) * 250, qty, expiry: inDays(days),
        rx: flags.includes('r'), fridge: flags.includes('f'), minStock: flags.includes('f') ? 3 : 5,
        loc: { unit: unitId, level: spot.level, slot: spot.slot },
      }));
      n++;
    }
  }
  return out;
}

// Units added to the demo layout after the first release, for upgrading saved demo data.
export const NEW_DEMO_UNITS = ['H', 'I', 'J', 'K'];
export const DEMO_VERSION = 2;

// Demo interaction rules keyed by ingredientKey. Not clinical guidance.
export const INTERACTIONS = [
  { a: 'warfarin', b: 'aspirin', level: 'high', en: 'Higher bleeding risk when combined.', ar: 'خطر نزف أعلى عند الجمع بينهما.' },
  { a: 'warfarin', b: 'ibuprofen', level: 'high', en: 'NSAIDs raise bleeding risk with warfarin.', ar: 'مضادات الالتهاب تزيد خطر النزف مع الوارفارين.' },
  { a: 'warfarin', b: 'diclofenac', level: 'high', en: 'NSAIDs raise bleeding risk with warfarin.', ar: 'مضادات الالتهاب تزيد خطر النزف مع الوارفارين.' },
  { a: 'clarithromycin', b: 'atorvastatin', level: 'high', en: 'Raises statin levels; risk of muscle damage.', ar: 'يرفع مستوى الستاتين؛ خطر تلف العضلات.' },
  { a: 'aspirin', b: 'ibuprofen', level: 'medium', en: 'Ibuprofen can reduce aspirin\'s heart protection.', ar: 'قد يقلل الإيبوبروفين من حماية الأسبرين للقلب.' },
  { a: 'ciprofloxacin', b: 'warfarin', level: 'medium', en: 'May increase warfarin effect; monitor INR.', ar: 'قد يزيد من تأثير الوارفارين؛ راقب INR.' },
  // Omeprazole and esomeprazole block CYP2C19, which clopidogrel needs to become active,
  // so the antiplatelet effect drops. Pantoprazole is the usual alternative.
  { a: 'clopidogrel', b: 'omeprazole', level: 'high', en: 'Contraindicated: omeprazole reduces clopidogrel\'s antiplatelet effect (CYP2C19). Avoid together; pantoprazole is usually preferred.', ar: 'مضاد استطباب: الأوميبرازول يقلل فعالية الكلوبيدوغريل (CYP2C19). تجنّب الجمع؛ يُفضَّل عادةً البانتوبرازول.' },
  { a: 'clopidogrel', b: 'esomeprazole', level: 'high', en: 'Contraindicated: esomeprazole reduces clopidogrel\'s antiplatelet effect (CYP2C19). Avoid together; pantoprazole is usually preferred.', ar: 'مضاد استطباب: الإيزوميبرازول يقلل فعالية الكلوبيدوغريل (CYP2C19). تجنّب الجمع؛ يُفضَّل عادةً البانتوبرازول.' },
  { a: 'clopidogrel', b: 'warfarin', level: 'high', en: 'Much higher bleeding risk when combined.', ar: 'خطر نزف أعلى بكثير عند الجمع بينهما.' },
  { a: 'clopidogrel', b: 'ibuprofen', level: 'medium', en: 'NSAIDs add to bleeding risk with clopidogrel.', ar: 'مضادات الالتهاب تزيد خطر النزف مع الكلوبيدوغريل.' },
  { a: 'clopidogrel', b: 'diclofenac', level: 'medium', en: 'NSAIDs add to bleeding risk with clopidogrel.', ar: 'مضادات الالتهاب تزيد خطر النزف مع الكلوبيدوغريل.' },
];

// Well-known interactions written as families: every drug in `a` against every
// drug in `b`. Added to INTERACTIONS below (pairs already listed above win).
const NSAIDS = ['ibuprofen', 'diclofenac', 'naproxen', 'mefenamic', 'meloxicam', 'piroxicam', 'ketoprofen', 'indomethacin', 'celecoxib', 'etoricoxib', 'ketorolac', 'nimesulide'];
const STRONG_3A4 = ['clarithromycin', 'erythromycin', 'ketoconazole', 'itraconazole'];
const SSRIS = ['fluoxetine', 'sertraline', 'paroxetine', 'citalopram', 'escitalopram', 'fluvoxamine'];
const NITRATES = ['isosorbide', 'nitroglycerin', 'glyceryl trinitrate'];
const ACEI_ARB = ['lisinopril', 'enalapril', 'captopril', 'ramipril', 'perindopril', 'losartan', 'valsartan', 'irbesartan', 'candesartan', 'telmisartan'];
const BENZOS = ['alprazolam', 'diazepam', 'lorazepam', 'clonazepam', 'bromazepam'];
const OPIOIDS = ['tramadol', 'codeine', 'morphine', 'dihydrocodeine', 'oxycodone'];
const MINERALS = ['calcium', 'iron', 'ferrous', 'magnesium', 'zinc', 'aluminium hydroxide', 'antacid'];
export const INTERACTION_GROUPS = [
  { a: ['warfarin'], b: ['metronidazole', 'fluconazole', 'miconazole', 'co-trimoxazole', 'sulfamethoxazole', 'clarithromycin', 'erythromycin', 'amiodarone'], level: 'high', en: 'Raises warfarin levels — serious bleeding risk. Needs a doctor to adjust and check INR.', ar: 'يرفع مستوى الوارفارين — خطر نزف شديد. يحتاج طبيباً لتعديل الجرعة وفحص INR.' },
  { a: ['warfarin'], b: NSAIDS.filter((x) => !['ibuprofen', 'diclofenac'].includes(x)), level: 'high', en: 'Anti-inflammatories raise bleeding risk with warfarin.', ar: 'مضادات الالتهاب تزيد خطر النزف مع الوارفارين.' },
  { a: ['simvastatin', 'lovastatin'], b: STRONG_3A4, level: 'high', en: 'Contraindicated: raises statin levels a lot — risk of severe muscle damage (rhabdomyolysis).', ar: 'مضاد استطباب: يرفع مستوى الستاتين كثيراً — خطر تلف عضلي شديد.' },
  { a: ['atorvastatin'], b: ['erythromycin', 'itraconazole', 'ketoconazole'], level: 'medium', en: 'Raises atorvastatin levels; watch for muscle pain.', ar: 'يرفع مستوى الأتورفاستاتين؛ انتبه لآلام العضلات.' },
  { a: ['sildenafil', 'tadalafil', 'vardenafil'], b: NITRATES, level: 'high', en: 'Contraindicated: dangerous drop in blood pressure.', ar: 'مضاد استطباب: هبوط خطير في ضغط الدم.' },
  { a: ['tramadol'], b: SSRIS, level: 'high', en: 'Risk of serotonin syndrome and seizures.', ar: 'خطر متلازمة السيروتونين والتشنجات.' },
  { a: BENZOS, b: OPIOIDS, level: 'high', en: 'Together they can slow or stop breathing. Avoid unless a doctor planned it.', ar: 'معاً قد يبطئان التنفس أو يوقفانه. تجنّب إلا بخطة من الطبيب.' },
  { a: ['methotrexate'], b: ['trimethoprim', 'co-trimoxazole', 'sulfamethoxazole'], level: 'high', en: 'Can cause severe bone-marrow toxicity.', ar: 'قد يسبب تسمماً شديداً لنخاع العظم.' },
  { a: ['methotrexate'], b: NSAIDS, level: 'medium', en: 'Anti-inflammatories can raise methotrexate levels; check the dose with the doctor.', ar: 'مضادات الالتهاب قد ترفع مستوى الميثوتريكسات؛ راجع الجرعة مع الطبيب.' },
  { a: ['ciprofloxacin'], b: ['tizanidine'], level: 'high', en: 'Contraindicated: tizanidine levels rise sharply — very low blood pressure and drowsiness.', ar: 'مضاد استطباب: يرتفع التيزانيدين كثيراً — هبوط ضغط ونعاس شديد.' },
  { a: ['ciprofloxacin'], b: ['theophylline', 'aminophylline'], level: 'high', en: 'Raises theophylline levels — risk of seizures and heart rhythm problems.', ar: 'يرفع مستوى الثيوفيلين — خطر تشنجات واضطراب نظم القلب.' },
  { a: ['domperidone'], b: STRONG_3A4, level: 'high', en: 'Contraindicated: risk of dangerous heart rhythm (QT prolongation).', ar: 'مضاد استطباب: خطر اضطراب خطير في نظم القلب (إطالة QT).' },
  { a: ['carbamazepine'], b: ['clarithromycin', 'erythromycin'], level: 'high', en: 'Raises carbamazepine to toxic levels.', ar: 'يرفع الكاربامازيبين إلى مستوى سام.' },
  { a: ['digoxin'], b: ['amiodarone', 'clarithromycin', 'verapamil'], level: 'high', en: 'Raises digoxin levels — risk of toxicity.', ar: 'يرفع مستوى الديجوكسين — خطر التسمم.' },
  { a: ['lithium'], b: [...NSAIDS, ...ACEI_ARB], level: 'high', en: 'Raises lithium levels — risk of toxicity.', ar: 'يرفع مستوى الليثيوم — خطر التسمم.' },
  { a: ['spironolactone', 'eplerenone', 'amiloride'], b: ['potassium'], level: 'high', en: 'Risk of dangerously high potassium.', ar: 'خطر ارتفاع البوتاسيوم إلى حد خطير.' },
  { a: ACEI_ARB, b: ['spironolactone', 'potassium', 'amiloride'], level: 'medium', en: 'Can raise potassium; needs blood tests.', ar: 'قد يرفع البوتاسيوم؛ يحتاج تحاليل دم.' },
  { a: ACEI_ARB, b: NSAIDS, level: 'medium', en: 'Anti-inflammatories can weaken blood-pressure control and strain the kidneys.', ar: 'مضادات الالتهاب قد تضعف ضبط الضغط وترهق الكلى.' },
  { a: ['simvastatin'], b: ['amlodipine', 'diltiazem', 'verapamil'], level: 'medium', en: 'Keep simvastatin at a low dose (20 mg or less) with this.', ar: 'أبقِ السيمفاستاتين بجرعة منخفضة (20 ملغ أو أقل) معه.' },
  { a: ['alprazolam'], b: STRONG_3A4, level: 'medium', en: 'Raises alprazolam levels — more drowsiness.', ar: 'يرفع مستوى الألبرازولام — نعاس أكثر.' },
  { a: ['prednisolone', 'prednisone', 'dexamethasone'], b: NSAIDS, level: 'medium', en: 'Higher risk of stomach bleeding; consider stomach protection.', ar: 'خطر أعلى لنزف المعدة؛ فكّر في حماية المعدة.' },
  { a: ['ciprofloxacin', 'levofloxacin', 'moxifloxacin', 'doxycycline', 'tetracycline', 'levothyroxine'], b: MINERALS, level: 'medium', en: 'Blocks absorption. Take them at least 2–4 hours apart.', ar: 'يمنع الامتصاص. خذهما بفارق 2–4 ساعات على الأقل.' },
  { a: ['sumatriptan', 'rizatriptan', 'zolmitriptan'], b: SSRIS, level: 'medium', en: 'Small risk of serotonin syndrome; watch for agitation, sweating, shaking.', ar: 'خطر بسيط لمتلازمة السيروتونين؛ انتبه للهياج والتعرق والارتجاف.' },
  { a: NSAIDS, b: NSAIDS, level: 'medium', en: 'Two anti-inflammatories together: more stomach and kidney harm, no extra benefit.', ar: 'مضادان للالتهاب معاً: ضرر أكبر للمعدة والكلى دون فائدة إضافية.' },
  { a: ['valproate', 'valproic'], b: ['carbapenem', 'meropenem', 'imipenem', 'ertapenem'], level: 'high', en: 'Valproate levels can drop fast — risk of seizures.', ar: 'قد ينخفض الفالبروات بسرعة — خطر نوبات صرع.' },
];
{
  const seen = new Set(INTERACTIONS.map((r) => [r.a, r.b].sort().join('|')));
  for (const g of INTERACTION_GROUPS) for (const a of g.a) for (const b of g.b) {
    if (a === b) continue;
    const k = [a, b].sort().join('|'); if (seen.has(k)) continue;
    seen.add(k); INTERACTIONS.push({ a, b, level: g.level, en: g.en, ar: g.ar });
  }
}



// Deterministic pseudo-random history so the dashboard has something to show.
export function sampleSales(drugs) {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const sales = [];
  // Bepanthen, Dettol and Centrum never sell in the demo, so they show as slow movers.
  const slow = new Set(['d31', 'd35', 'd36']);
  const sellable = drugs.filter((x) => x.qty > 0 && !slow.has(x.id));
  for (let day = 30; day >= 0; day--) {
    const n = day === 0 ? 6 : day > 6 ? 5 + Math.floor(rnd() * 6) : 9 + Math.floor(rnd() * 10);
    for (let i = 0; i < n; i++) {
      let t = new Date(); t.setDate(t.getDate() - day); t.setHours(9 + Math.floor(rnd() * 12), Math.floor(rnd() * 60));
      if (day === 0) t = new Date(Date.now() - (10 + rnd() * 300) * 60000);
      const items = [];
      const k = 1 + Math.floor(rnd() * 3);
      for (let j = 0; j < k; j++) {
        const dr = sellable[Math.floor(rnd() * sellable.length)];
        if (items.find((it) => it.id === dr.id)) continue;
        items.push({ id: dr.id, name: dr.name, qty: 1 + Math.floor(rnd() * 2), price: dr.price, cost: dr.cost });
      }
      sales.push(makeSale(items, t, 'S' + (1000 + sales.length)));
    }
  }
  return sales;
}

export function makeSale(items, date = new Date(), id) {
  const total = items.reduce((s, it) => s + it.price * it.qty, 0);
  const cost = items.reduce((s, it) => s + it.cost * it.qty, 0);
  return { id: id || 'S' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase(), at: date.toISOString(), items, total, cost, profit: total - cost, discount: 0 };
}

// ---------- the real pharmacy (from the shelf photo, 23 Nov 2026) ----------
// Two white wall cabinets with blue doors; top 3 shelves glass. Levels count
// from the lowest shelf above the doors (0) to the top glass shelf (5); slots
// run left to right. Stock is an estimate from the photo; prices are not set.
export const PHOTO_UNITS = [
  { id: 'P', name: 'Wall cabinet · left', nameAr: 'الخزانة اليسرى', type: 'cabinet', x: -4.4, z: 6.1, rot: Math.PI, width: 1.9, levels: 6, slots: 5, glass: 3, color: '#1f3fbf' },
  { id: 'Q', name: 'Wall cabinet · right', nameAr: 'الخزانة اليمنى', type: 'cabinet', x: -6.4, z: 6.1, rot: Math.PI, width: 1.9, levels: 6, slots: 5, glass: 3, color: '#1f3fbf' },
];

const ph = (id, unit, level, slot, o) => ({
  id, minStock: 3, rx: false, fridge: false, cost: 0, price: 0, category: 'Other', form: 'box', barcode: '',
  supplierId: 's1', fromPhoto: true, loc: { unit, level, slot }, expiry: '', photo: packPhoto(id), ...o,
});

// Front-of-pack pictures cut from the same shelf photo (only the ones that came out clear).
export const PACK_PHOTOS = 'p02 p03 p04 p05 p06 p08 p09 p11 p12 p14 p15 p16 q03 q05 q06 q08 q09 q11 q12 q13 q14 q15 q16 q17 q18 q19 q20 q21 q22'.split(' ');
export const packPhoto = (id) => (PACK_PHOTOS.includes(id) ? `img/packs/${id}.jpg` : undefined);

export function photoDrugs() {
  return [
    // Left cabinet (P)
    ph('p01', 'P', 5, 0, { name: 'Coxib 200mg', generic: 'Celecoxib', ingredientKey: 'celecoxib', category: 'Pain', color: '#dc2626', qty: 6, rx: true }),
    ph('p02', 'P', 4, 0, { name: 'Ralef 90', generic: 'Etoricoxib', ingredientKey: 'etoricoxib', category: 'Pain', color: '#1d4ed8', qty: 10, rx: true }),
    ph('p03', 'P', 4, 1, { name: 'Alzac 20', generic: 'Fluoxetine', ingredientKey: 'fluoxetine', category: 'Psychiatry', color: '#0284c7', qty: 3, rx: true }),
    ph('p04', 'P', 4, 2, { name: 'Fe-Folic', generic: 'Iron + Folic acid', ingredientKey: 'iron-folic', category: 'Vitamins', color: '#b91c1c', qty: 8 }),
    ph('p05', 'P', 3, 0, { name: 'Mesporin 1000 IV', generic: 'Ceftriaxone', ingredientKey: 'ceftriaxone', category: 'Antibiotic', color: '#2563eb', qty: 8, rx: true }),
    ph('p06', 'P', 3, 1, { name: 'Probeta', generic: 'To confirm', category: 'Other', color: '#1e40af', qty: 6, rx: true, confirm: true }),
    ph('p07', 'P', 2, 0, { name: 'Ceftriaxone 1g IM/IV', generic: 'Ceftriaxone', ingredientKey: 'ceftriaxone', category: 'Antibiotic', color: '#64748b', qty: 30, rx: true }),
    ph('p08', 'P', 2, 2, { name: 'Amikacin 500mg', generic: 'Amikacin', ingredientKey: 'amikacin', category: 'Antibiotic', color: '#2563eb', qty: 16, rx: true }),
    ph('p09', 'P', 2, 3, { name: 'Amikamics 500', generic: 'Amikacin', ingredientKey: 'amikacin', category: 'Antibiotic', color: '#7f1d1d', qty: 4, rx: true }),
    ph('p10', 'P', 1, 0, { name: 'Cefotaxime 500mg', generic: 'Cefotaxime', ingredientKey: 'cefotaxime', category: 'Antibiotic', color: '#f59e0b', qty: 12, rx: true }),
    ph('p11', 'P', 1, 2, { name: 'Cefotaxime 1g', generic: 'Cefotaxime', ingredientKey: 'cefotaxime', category: 'Antibiotic', color: '#94a3b8', qty: 20, rx: true }),
    ph('p12', 'P', 0, 0, { name: 'Danasetron', generic: 'Ondansetron', ingredientKey: 'ondansetron', category: 'Stomach', color: '#ca8a04', qty: 10, rx: true }),
    ph('p13', 'P', 0, 1, { name: 'Lasix 20mg', generic: 'Furosemide', ingredientKey: 'furosemide', category: 'Heart', color: '#0f766e', qty: 6, rx: true }),
    ph('p14', 'P', 0, 2, { name: 'Cimetcen', generic: 'Cimetidine', ingredientKey: 'cimetidine', category: 'Stomach', color: '#475569', qty: 3, rx: true }),
    ph('p15', 'P', 0, 3, { name: 'Dodex', generic: 'Vitamin B12', ingredientKey: 'vitamin-b12', category: 'Vitamins', color: '#1d4ed8', qty: 4 }),
    ph('p16', 'P', 0, 4, { name: 'Metronidazole Injection', generic: 'Metronidazole', ingredientKey: 'metronidazole', category: 'Antibiotic', form: 'bottle', color: '#16a34a', qty: 6, rx: true }),
    // Right cabinet (Q)
    ph('q01', 'Q', 5, 1, { name: 'Nexium 40mg', generic: 'Esomeprazole', ingredientKey: 'esomeprazole', category: 'Stomach', color: '#6d28d9', qty: 12 }),
    ph('q02', 'Q', 5, 3, { name: 'Duspatalin', generic: 'Mebeverine', ingredientKey: 'mebeverine', category: 'Stomach', color: '#16a34a', qty: 6 }),
    ph('q03', 'Q', 4, 1, { name: 'Colona', generic: 'Mebeverine + Sulpiride', ingredientKey: 'mebeverine', category: 'Stomach', color: '#eab308', qty: 6, rx: true }),
    ph('q04', 'Q', 4, 2, { name: 'Aprazole 20 / 40', generic: 'To confirm (likely a PPI)', category: 'Stomach', color: '#94a3b8', qty: 10, confirm: true }),
    ph('q05', 'Q', 4, 3, { name: 'Riopal', generic: 'To confirm', category: 'Other', color: '#7c3aed', qty: 6, confirm: true }),
    ph('q06', 'Q', 3, 0, { name: 'IB-LAX', generic: 'To confirm (laxative?)', category: 'Stomach', color: '#cbd5e1', qty: 20, confirm: true }),
    ph('q07', 'Q', 3, 2, { name: 'Drotaspan', generic: 'To confirm', category: 'Stomach', color: '#0ea5e9', qty: 6, confirm: true }),
    ph('q08', 'Q', 3, 4, { name: 'BioBloat', generic: 'Dietary supplement', ingredientKey: 'biobloat', category: 'Supplements', color: '#1d4ed8', qty: 12 }),
    ph('q09', 'Q', 2, 0, { name: 'Osteo-Lis', generic: 'Calcium + Vitamin D3', ingredientKey: 'calcium-d3', category: 'Vitamins', color: '#111827', qty: 12 }),
    ph('q10', 'Q', 2, 1, { name: 'Osteopro', generic: 'Calcium + Vitamin D', ingredientKey: 'calcium-d3', category: 'Vitamins', color: '#ea580c', qty: 8 }),
    ph('q11', 'Q', 2, 2, { name: 'OStrong', generic: 'Calcium supplement', ingredientKey: 'calcium-d3', category: 'Vitamins', color: '#1e40af', qty: 4 }),
    ph('q12', 'Q', 2, 3, { name: 'Nutrimax', generic: 'Multivitamin', ingredientKey: 'multivitamin', category: 'Vitamins', color: '#334155', qty: 12 }),
    ph('q13', 'Q', 2, 4, { name: 'Multivite', generic: 'Multivitamin', ingredientKey: 'multivitamin', category: 'Vitamins', color: '#2563eb', qty: 8 }),
    ph('q14', 'Q', 1, 1, { name: 'Skyvit D3', generic: 'Vitamin D3', ingredientKey: 'vitamin-d3', category: 'Vitamins', color: '#0369a1', qty: 2 }),
    ph('q15', 'Q', 1, 2, { name: 'Artivo Flex', generic: 'Joint supplement', category: 'Supplements', form: 'bottle', color: '#1e3a8a', qty: 2 }),
    ph('q16', 'Q', 1, 3, { name: 'Vitamin E', generic: 'Vitamin E', ingredientKey: 'vitamin-e', category: 'Vitamins', form: 'bottle', color: '#15803d', qty: 2 }),
    ph('q17', 'Q', 1, 4, { name: 'BioVita', generic: 'Multivitamin', ingredientKey: 'multivitamin', category: 'Vitamins', color: '#b45309', qty: 3 }),
    ph('q18', 'Q', 0, 0, { name: 'Astramol', generic: 'To confirm', category: 'Other', color: '#dc2626', qty: 14, confirm: true }),
    ph('q19', 'Q', 0, 1, { name: 'Osteo-Alfa 0.25 / 1 mcg', generic: 'Alfacalcidol', ingredientKey: 'alfacalcidol', category: 'Vitamins', color: '#ea580c', qty: 5, rx: true }),
    ph('q20', 'Q', 0, 2, { name: 'Xanax 0.25 / 0.5mg', generic: 'Alprazolam', ingredientKey: 'alprazolam', category: 'Psychiatry', color: '#1e3a8a', qty: 3, rx: true }),
    ph('q21', 'Q', 0, 3, { name: 'Depakine 200mg', generic: 'Sodium valproate', ingredientKey: 'valproate', category: 'Neurology', color: '#0e7490', qty: 2, rx: true }),
    ph('q22', 'Q', 0, 4, { name: 'Anginovag Spray', generic: 'Throat spray', ingredientKey: 'anginovag', category: 'Cold', form: 'spray', color: '#1d4ed8', qty: 2 }),
  ];
}
