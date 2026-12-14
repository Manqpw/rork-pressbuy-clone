#!/usr/bin/env bash
# Walkthrough (no secrets in this script): create the Apple Wallet Order Type ID
# certificate and export the PEMs the backend reads as
# WALLET_ORDER_CERT_PEM, WALLET_ORDER_KEY_PEM and WALLET_WWDR_CERT_PEM.
set -euo pipefail

OUT_DIR="${1:-wallet-certs}"
mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR" || true

echo "1. In the Apple Developer portal (developer.apple.com > Certificates),"
echo "   choose '+' and create an 'Order Type ID Certificate' for"
echo "   order.com.pressbuy.purchase (upload a CSR generated in Keychain Access:"
echo "   Certificate Assistant > Request a Certificate From a Certificate Authority,"
echo "   saved to disk, key pair saved). Download the .cer file."
echo "2. Download the Apple Wallet / WWDR intermediate certificate from Apple PKI"
echo "   (https://www.apple.com/certificateauthority/ - Worldwide Developer Relations)."
read -r -p "Path to the downloaded Order Type .cer (DER): " CER_PATH
read -r -p "Path to the WWDR .cer/.pem: " WWDR_PATH

if [ "${CER_PATH##*.}" = "cer" ]; then
  openssl x509 -inform DER -in "$CER_PATH" -out "$OUT_DIR/wallet_order_cert.pem"
else
  cp "$CER_PATH" "$OUT_DIR/wallet_order_cert.pem"
fi
if [ "${WWDR_PATH##*.}" = "cer" ]; then
  openssl x509 -inform DER -in "$WWDR_PATH" -out "$OUT_DIR/wallet_wwdr_cert.pem"
else
  cp "$WWDR_PATH" "$OUT_DIR/wallet_wwdr_cert.pem"
fi

echo "3. In Keychain Access, select the private key for the Order Type certificate,"
echo "   File > Export Items... and export it as PEM (PKCS#8) to $OUT_DIR/wallet_order_key.pem"
echo "   with a password you store only in your secret manager."
openssl verify -CAfile "$OUT_DIR/wallet_wwdr_cert.pem" "$OUT_DIR/wallet_order_cert.pem" || true

cat <<EOF
Done. Set these server-side environment variables from the PEM files
(never commit the key PEM):
  WALLET_ORDER_CERT_PEM    <- $OUT_DIR/wallet_order_cert.pem
  WALLET_ORDER_KEY_PEM     <- $OUT_DIR/wallet_order_key.pem
  WALLET_WWDR_CERT_PEM     <- $OUT_DIR/wallet_wwdr_cert.pem
Keep $OUT_DIR/wallet_order_key.pem mode 600 and out of git.
EOF
