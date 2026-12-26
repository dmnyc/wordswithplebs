import { describe, expect, it } from "vitest";
import { fitWithin, imageFileName, sniffImageType, stripMetadata } from "../../src/composer/imagePrep";

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(
    parts.flatMap((p) => (typeof p === "string" ? Array.from(p, (c) => c.charCodeAt(0)) : p)),
  );
const text = (b: Uint8Array | null) => String.fromCharCode(...(b ?? []));

const segment = (marker: number, body: number[]) => [
  0xff,
  marker,
  ((body.length + 2) >> 8) & 255,
  (body.length + 2) & 255,
  ...body,
];
const chars = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const exif = (orientation: number) =>
  segment(0xe1, [
    ...chars("Exif"), 0, 0,
    0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, // little-endian TIFF
    1, 0, // one entry
    0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0,
    ...chars("GPS 37.77,-122.41"),
  ]);
const jpeg = (...segs: number[][]) =>
  new Uint8Array([0xff, 0xd8, ...segs.flat(), 0xff, 0xda, 0, 2, 9, 8, 7, 0xff, 0xd9]);

const chunk = (type: string, body: number[]) => [
  0, 0, 0, body.length, ...chars(type), ...body, 1, 2, 3, 4,
];
const riff = (type: string, body: number[]) => [
  ...chars(type), body.length, 0, 0, 0, ...body, ...(body.length % 2 ? [0] : []),
];

describe("stripMetadata", () => {
  it("removes a photo's location, captions and comments but keeps its colors and pixels", () => {
    const out = stripMetadata(
      jpeg(exif(1), segment(0xe2, chars("ICC_PROFILE")), segment(0xed, chars("caption")), segment(0xfe, chars("note"))),
      "image/jpeg",
    );
    expect(text(out)).not.toMatch(/GPS|Exif|caption|note/);
    expect(text(out)).toContain("ICC_PROFILE");
    expect(Array.from(out!.slice(-9))).toEqual([0xff, 0xda, 0, 2, 9, 8, 7, 0xff, 0xd9]);
  });

  it("keeps which way up a turned photo is, and nothing else about it", () => {
    const out = stripMetadata(jpeg(exif(6)), "image/jpeg")!;
    expect(text(out)).not.toContain("GPS");
    expect(text(out)).toContain("Exif");
    // Cleaning it again reads the same orientation back.
    expect(stripMetadata(out, "image/jpeg")).toEqual(out);
    expect(Array.from(out.slice(22, 34))).toEqual([1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0]);
  });

  it("refuses a photo it can't read rather than letting it through", () => {
    expect(stripMetadata(new Uint8Array([0xff, 0xd8, 1, 2, 3, 4, 5, 6]), "image/jpeg")).toBeNull();
    expect(stripMetadata(new Uint8Array([...new Array(8).fill(0), 9, 9, 9, 9, ...chars("IDAT"), 1, 2, 3, 4]), "image/png")).toBeNull();
  });

  it("removes text and EXIF from a PNG", () => {
    const png = new Uint8Array([
      0x89, ...chars("PNG"), 13, 10, 26, 10,
      ...chunk("IHDR", [1]), ...chunk("eXIf", chars("GPS")), ...chunk("tEXt", chars("Author")),
      ...chunk("IDAT", [5, 6]), ...chunk("IEND", []),
    ]);
    const out = text(stripMetadata(png, "image/png"));
    expect(out).not.toMatch(/GPS|Author/);
    expect(out).toMatch(/IHDR.*IDAT.*IEND/s);
  });

  it("removes EXIF from a WebP and fixes up its header", () => {
    const body = [
      ...riff("VP8X", [0x1c, 0, 0, 0, 1, 0, 0, 1, 0, 0]), ...riff("VP8 ", [1, 2, 3]), ...riff("EXIF", chars("GPS")),
    ];
    const webp = new Uint8Array([...chars("RIFF"), body.length + 4, 0, 0, 0, ...chars("WEBP"), ...body]);
    const out = stripMetadata(webp, "image/webp")!;
    expect(text(out)).not.toMatch(/GPS|EXIF/);
    expect(out[20]).toBe(0x10); // transparency stays, the EXIF and XMP flags go
    expect(new DataView(out.buffer).getUint32(4, true)).toBe(out.length - 8);
  });
});

describe("picking and sizing", () => {
  it("goes by what the file is, not its name", () => {
    expect(sniffImageType(jpeg(exif(1)))).toBe("image/jpeg");
    expect(sniffImageType(bytes("GIF89a", [0, 0, 0, 0, 0, 0]))).toBe("image/gif");
    expect(sniffImageType(bytes([0, 0, 0, 24], "ftypmif1", [0, 0, 0, 0], "heic"))).toBe("image/heic");
    expect(sniffImageType(bytes("<svg onload=alert(1)>"))).toBeNull();
  });

  it("only shrinks what is over 2048 px", () => {
    expect(fitWithin(2048, 100)).toBeNull();
    expect(fitWithin(4032, 3024)).toEqual({ width: 2048, height: 1536 });
  });

  it("names a picture after its file, ending as it will be saved", () => {
    expect(imageFileName("Board.JPEG", "image/jpeg")).toBe("Board.JPEG");
    expect(imageFileName("my.board.png", "image/jpeg")).toBe("my.board.jpg");
    expect(imageFileName("board", "image/webp")).toBe("board.webp");
    expect(imageFileName("", "image/png")).toBe("image.png");
    expect(imageFileName(".png", "image/png")).toBe("image.png");
  });
});
