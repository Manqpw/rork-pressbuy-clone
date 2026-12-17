import forge from "node-forge";

export interface TestWalletCerts {
  readonly certPem: string;
  readonly keyPem: string;
  readonly wwdrCertPem: string;
  readonly wwdrKeyPem: string;
}

function pemFromArrayBuffer(label: string, buffer: ArrayBuffer): string {
  const b64 = Buffer.from(buffer).toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 64) lines.push(b64.slice(i, i + 64));
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

async function rsaKeyPair(): Promise<{ keyPem: string; publicKey: forge.pki.PublicKey }> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pkcs8 = (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer;
  const spki = (await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer;
  const publicKey = forge.pki.publicKeyFromPem(pemFromArrayBuffer("PUBLIC KEY", spki));
  return { keyPem: pemFromArrayBuffer("PRIVATE KEY", pkcs8), publicKey };
}

function makeCert(params: {
  subjectCN: string;
  issuerCN: string;
  subjectPublicKey: forge.pki.PublicKey;
  issuerKey: forge.pki.rsa.PrivateKey;
  isCA: boolean;
  serialHex: string;
}): string {
  const cert = forge.pki.createCertificate();
  cert.publicKey = params.subjectPublicKey;
  cert.serialNumber = params.serialHex;
  const now = new Date();
  cert.validity.notBefore = new Date(now.getTime() - 60_000);
  cert.validity.notAfter = new Date(now.getTime() + 365 * 24 * 3600 * 1000);
  const subject = [{ name: "commonName", value: params.subjectCN }];
  const issuer = [{ name: "commonName", value: params.issuerCN }];
  cert.setSubject(subject);
  cert.setIssuer(issuer);
  cert.setExtensions([
    { name: "basicConstraints", cA: params.isCA, critical: true },
    { name: "keyUsage", keyCertSign: params.isCA, digitalSignature: !params.isCA, critical: true },
  ]);
  cert.sign(params.issuerKey, forge.md.sha256.create());
  return forge.pki.certificateToPem(cert);
}

/** Generates a leaf Order Type certificate and its WWDR CA chain at runtime. No key material is committed. */
export async function generateTestWalletCerts(): Promise<TestWalletCerts> {
  const wwdr = await rsaKeyPair();
  const leaf = await rsaKeyPair();
  const wwdrKey = forge.pki.privateKeyFromPem(wwdr.keyPem) as forge.pki.rsa.PrivateKey;
  const wwdrCertPem = makeCert({ subjectCN: "Test WWDR CA", issuerCN: "Test WWDR CA", subjectPublicKey: wwdr.publicKey, issuerKey: wwdrKey, isCA: true, serialHex: "01" });
  const certPem = makeCert({ subjectCN: "order.com.pressbuy.purchase", issuerCN: "Test WWDR CA", subjectPublicKey: leaf.publicKey, issuerKey: wwdrKey, isCA: false, serialHex: "02" });
  return { certPem, keyPem: leaf.keyPem, wwdrCertPem, wwdrKeyPem: wwdr.keyPem };
}

export async function generateTestApnsKeyP8(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pkcs8 = (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer;
  return pemFromArrayBuffer("PRIVATE KEY", pkcs8);
}
