const recognizedSourceV10Fingerprints = new Set([
  // Instalación creada con el esquema actual.
  'c5a129e2d98ad16a28983fe6b97e2d3e5facbce09e474e8cccc39693fc021254',
  // Instalación v8 reconocida, migrada por Flutter hasta v10.
  'ef3bd9c5f9c5388a4d620126231bf49dffa81f86967923df312d001196b911c9',
]);

// S1 pedidos: firmas completas acreditadas por supplier_order_schema_test.dart.
const recognizedSourceV11Fingerprints = new Set([
  '22b3497e2ff19dd0cc02e2dc928bb03d4a0ea755a0cb76ab18dffc3fc15a1c26',
  'e0f1a917e9a921777dc3026d6e200fc32238376ddcc2f95f26ac3801dd289ca8',
  'ff1119d4d3c32ceb53f0ac5914e4fcce5bd528e20e528bf23d7aa025f3d92ebd',
]);

// Shared cash v12: actual Drift creation and all accredited v8-v11 migrations.
const recognizedSourceV12Fingerprints = new Set([
  '456519c74d37d0d18f1ce6fe8e920bad38819158d460d1d55b336366d6504250',
  '68d89a00fff1a8171f133187228fdb496ab272b340a6d290a57fed9d735e5b8a',
  '8b5ca9aa8625c996afd082ee764db323ff0aadb3de9d0668f681aa8b49302883',
  '089b41e1d97f1586a6070f312fb5ccfdd0ff37761c2f630aba637236272ddc46',
]);

// Accredited with Flutter recovery_source_schema_test.dart, from historical DDL
// migrated by prepareAppDatabase and the real Drift v18 creation path.
const recognizedSourceV18Fingerprints = new Set([
  '588cbab080ad33519f635e20a2a09f47c9b0731726c6de778d9a3abbb81d9cc4',
  '5986dcaef2e1bd9ff2670fa5a4a66c9e68e492f3f2d9074b851b07cc22e430a1',
  '5a5a62de452a22cbe037a36783353ff8dec3528df6a6bba65183a0c4db3ddc0d',
  'a42c65490750548a8f2aa717bba236f865b08c5c58ff85aec559e02e5bcce706',
  'b99cdadde4cd075ce7b9451d7ab66b23959c8c22b6c20deea9cb4cdef5f49738',
  'dfccb37003459f336d44bc6d25029c66bb145a180f53c15021bcd4d214a307ba',
]);

// Flutter v19: códigos cortos; firmas de creación y migraciones físicas acreditadas.
const recognizedSourceV19Fingerprints = new Set([
  '0f7c9532a8124b480665ea761d2551a1a01655bd4092d6afbd598aec05b92d9a',
  '75b75b5081de7f41bb65ab3ad00db94a457f272a45c4704ae5b319743f3a6003',
  '8b6f60ffaae54bf9c05c79edab0543ea212af8518b9f02ad43c7ddd90850c70f',
  'b1253cb0a896ddcc7a7997799fd6881ecea27963863daac9a8523fa8e32bdc55',
  'bde46d5e42374673c443e7a8539e0b171698b5e05d957e1e6654e58dfc4b9d3a',
  'c76433c61d6fa45326c515327da8693af33f23bb4cd3214bd42df8a8e8fd648d',
]);

// Flutter v20: reasignación inactiva; huellas reales de creación y migración.
const recognizedSourceV20Fingerprints = new Set([
  '1034ff6cc4fbcaf6a0f8f901c349c28cb0baa2db4820b5cf01fee98067c4012e',
  '500b0415ff080d7fe29f5bdfd003ad0bb49cb07c1211380f4f15ed670835379d',
  '651c2a0ed49969338dd47b54a8cb1f0d426098fd323e312288b4f319cdd85eeb',
  '6bf3ab8c67c3aa013e4db40c4ddc1892bcfe2b53ecaf441922518eb870fa5ca0',
  '9c85a27f943fdcb9c3d2ff877d8c14a4410ea4c53b73dcf5ae70a661865766cf',
  'b3db83918b7e65c74259bab0b91a8d48e6131f571f1aa56b1fcc1874dbd63535',
]);

// v21: line pricing, accredited by Flutter fresh + physical migration routes.
const recognizedSourceV21Fingerprints = new Set([
  '16c91137d9c3531117f61e193eaa914cf221dea3877048f0a3d61f2612789f87',
  '50be81eca4cd973761e7a4fbc0508d79f27f9c7206b708fe791d09c157ddb9e9',
  '7e25c63e69b8a4c31ae28356f0dca1035d97898421f2552ecd4ee4403a0b52c3',
  '883aece055d33ec58f4f9f7d883b2180d2c6f2da6f59f22d10c3aa9f134c8aad',
  'bf53a862574c3106c59751ed629b5f7b9d5930303769d8c3390a071cb3987ba8',
  'd27963e78917e9538fa60930fc351da56b074cce3ccd6a6d7f4baf36d77a908d',
]);

// v22: cobro por tarjeta; huellas reales de creación y migración Flutter.
const recognizedSourceV22Fingerprints = new Set([
  '0c82a9dc2b6a414ca598fce10906c3a6d1da87a1fe6de2674c200d01bb27af08',
  '0e6aadf28bc49184d9a11efe434f77b48d4276aed13e7513eeeeb24991d55b75',
  '593d97886af0aef0fa4548bc546cdbd6a6e908acd584c0c5b7ce095bd60d7d52',
  'd54ab0ec88eacb0e6ccb0d765268e51c68616fc4f4df381802f6f67c657ef01d',
  'eb6fabaac1cfc6c40e1da3fe98adfbee8c4da614db0f178c930d2e79acb926ec',
  'f99bb60dc7db1c800e9dd72a147d598e71c329129fc6477eafdba0221659b9e7',
]);

// Flutter v23: cash rounding; fresh and physical migration routes accredited by
// recovery_source_schema_test.dart. See recovery_v23/accreditation.json.
const recognizedSourceV23Fingerprints = new Set([
  'dae8d09ca77ab978c63055c2563f6c4bf01833c695e4b21a1d553bb385195816',
  '38c5e39bccb728b1c89484bdfb48c8d58363cdaaf186d8fa7c384292b133ff2a',
  '98293dbbc4e53f95193b8a4524143fc68fb8e877d4051880f8bf4928f3c75ca5',
  '1c3ee00537df50c8b73519d642973242a7af00feca7fd7803f346e5da34c155d',
  'b5825551d4bb1a88eb6fc2de94654b083bca6cbfece165bf8ade7b2724f6eda2',
  '1d1bede22713d99e30677d0921ba5a3c2e25c3bae60336ae5334dd36657762b5',
  '723f0bcbaac5a8f68c0ab5f0a1ed73935070c061f1114fd40f38a09aadf443d5',
]);

export function isRecognizedRecoverySource(source: {
  schema_version: number;
  schema_fingerprint: string;
}): boolean {
  const versions = new Map([
    [10, recognizedSourceV10Fingerprints],
    [11, recognizedSourceV11Fingerprints],
    [12, recognizedSourceV12Fingerprints],
    [18, recognizedSourceV18Fingerprints],
    [19, recognizedSourceV19Fingerprints],
    [20, recognizedSourceV20Fingerprints],
    [21, recognizedSourceV21Fingerprints],
    [22, recognizedSourceV22Fingerprints],
    [23, recognizedSourceV23Fingerprints],
  ]);
  return (
    versions.get(source.schema_version)?.has(source.schema_fingerprint) ?? false
  );
}
