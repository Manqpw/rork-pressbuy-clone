import { mkdir } from "node:fs/promises";
import forge from "node-forge";
import { handleRequest } from "./app/routes";

function makeCert(): { certPem: string; keyPem: string } {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 24 * 3600 * 1000);
  const attrs = [{ name: "commonName", value: "PressBuy Local Wallet" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { certPem: forge.pki.certificateToPem(cert), keyPem: forge.pki.privateKeyToPem(keys.privateKey) };
}

const dataDir = process.env["PRESSBUY_DATA_DIR"] ?? `${process.cwd()}/.data/pressbuy`;
await mkdir(dataDir, { recursive: true });
process.env["PRESSBUY_DATA_DIR"] = dataDir;
process.env["PRESSBUY_LOCAL_AUTH"] = process.env["PRESSBUY_LOCAL_AUTH"] ?? "1";

if (!process.env["WALLET_ORDER_CERT_PEM"] || !process.env["WALLET_ORDER_KEY_PEM"] || !process.env["WALLET_WWDR_CERT_PEM"]) {
  const signer = makeCert();
  const wwdr = makeCert();
  process.env["WALLET_ORDER_CERT_PEM"] = signer.certPem;
  process.env["WALLET_ORDER_KEY_PEM"] = signer.keyPem;
  process.env["WALLET_WWDR_CERT_PEM"] = wwdr.certPem;
}

const port = Number(process.env["PRESSBUY_API_PORT"] ?? "43188");
const hostname = process.env["PRESSBUY_API_HOST"] ?? "127.0.0.1";

Bun.serve({
  hostname,
  port,
  fetch(request) {
    return handleRequest(request, process.env as Record<string, string | undefined>);
  },
});

console.log(`PressBuy API listening on http://${hostname}:${port}`);
