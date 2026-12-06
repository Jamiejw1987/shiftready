import 'server-only';
import QRCode from 'qrcode';
import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';
import { appUrl } from './texts';
import { displayMobile } from './phone';

/** The link inside a site's QR code. */
export const clockUrl = (code: string) => `${appUrl()}/c/${code}`;

const BLACK = rgb(0.043, 0.051, 0.063), BLUE = rgb(0.322, 0.439, 1), GREY = rgb(0.36, 0.4, 0.46);

/**
 * A4 poster for a site: Staff Selection UK logo, the QR code, and the site's name underneath.
 * Made to be emailed to the client, printed, laminated and put up.
 */
export async function posterPdf(p: { code: string; label: string; sample?: boolean }): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Staff Selection UK clock-in - ${p.label}`);
  const page = doc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold), reg = await doc.embedFont(StandardFonts.Helvetica);
  const centre = (text: string, y: number, size: number, font = bold, color = BLACK) => {
    let t = text;
    while (t.length > 3 && font.widthOfTextAtSize(t, size) > width - 80) t = t.slice(0, -1);
    page.drawText(t, { x: (width - font.widthOfTextAtSize(t, size)) / 2, y, size, font, color });
  };

  // Black band with the logo and name, like the app.
  page.drawRectangle({ x: 0, y: height - 150, width, height: 150, color: BLACK });
  page.drawRectangle({ x: 0, y: height - 154, width, height: 4, color: BLUE });
  try {
    // public/ isn't bundled with server code on Vercel, so fetch the logo from the app itself.
    const res = await fetch(`${appUrl()}/logo.png`, { cache: 'force-cache' });
    const png = await doc.embedPng(new Uint8Array(await res.arrayBuffer()));
    const s = 76 / png.height;
    page.drawImage(png, { x: 50, y: height - 113, width: png.width * s, height: 76 });
  } catch { /* logo missing: name only */ }
  page.drawText('STAFF SELECTION UK', { x: 142, y: height - 72, size: 30, font: bold, color: rgb(1, 1, 1) });
  page.drawText('SHIFTREADY CLOCK-IN', { x: 143, y: height - 98, size: 13, font: bold, color: BLUE });

  centre('Staff Selection UK workers', height - 215, 26);
  centre('Scan to clock in and out', height - 248, 22, reg);

  // The QR code, drawn as squares so it prints sharp at any size.
  const qr = QRCode.create(clockUrl(p.code), { errorCorrectionLevel: 'M' });
  const n = qr.modules.size, quiet = 4, box = 360, cell = box / (n + quiet * 2);
  const x0 = (width - box) / 2, y0 = height - 270 - box;
  page.drawRectangle({ x: x0, y: y0, width: box, height: box, color: rgb(1, 1, 1), borderColor: rgb(0.85, 0.87, 0.9), borderWidth: 1 });
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (qr.modules.get(r, c)) page.drawRectangle({ x: x0 + (c + quiet) * cell, y: y0 + box - (r + quiet + 1) * cell, width: cell + 0.2, height: cell + 0.2, color: BLACK });
  }

  centre(p.label, y0 - 50, 30);
  page.drawRectangle({ x: 60, y: 96, width: width - 120, height: 1, color: rgb(0.85, 0.87, 0.9) });
  const num = process.env.TWILIO_FROM_NUMBER ? displayMobile(process.env.TWILIO_FROM_NUMBER) : '';
  centre(num ? `No smartphone? Text IN to ${num} when you arrive, and OUT when you leave.` : 'No smartphone? Text IN to our ShiftReady number when you arrive, and OUT when you leave.', 70, 12, reg, GREY);
  centre('Working for a different agency? Please speak to your own agency.', 50, 12, reg, GREY);
  // Preview before the site's code exists: a sample QR that goes nowhere, clearly marked so it's never put up.
  if (p.sample) {
    const t = 'PREVIEW - NOT ACTIVE', size = 52, w = bold.widthOfTextAtSize(t, size);
    page.drawText(t, { x: width / 2 - (w / 2) * Math.cos(Math.PI / 5) + 10, y: height / 2 - (w / 2) * Math.sin(Math.PI / 5), size, font: bold, color: rgb(0.85, 0.15, 0.15), opacity: 0.35, rotate: degrees(36) });
  }
  return doc.save();
}

/** The QR code as an SVG, for showing on screen. */
export const qrSvg = (code: string) => QRCode.toString(clockUrl(code), { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
