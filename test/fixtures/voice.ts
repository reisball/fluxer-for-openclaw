export function nativeWav(seconds = 1) {
  const bytes = Buffer.alloc(44 + 8000 * 2 * seconds);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

export function nativeToneWav() {
  const bytes = nativeWav();
  for (let i = 0; i < 8000; i++) bytes.writeInt16LE(Math.round(10000 * Math.sin(i * Math.PI / 10)), 44 + i * 2);
  return bytes;
}

export function mp4SoundContainer(handler = "soun") {
  const box = (type: string, ...parts: Buffer[]) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + parts.reduce((size, part) => size + part.length, 0));
    header.write(type, 4);
    return Buffer.concat([header, ...parts]);
  };
  const handlerBytes = Buffer.alloc(24);
  handlerBytes.write(handler, 8);
  return Buffer.concat([
    box("ftyp", Buffer.from("M4A\0\0\0\0\0")), box("mdat", Buffer.alloc(8)),
    box("moov", box("trak", box("mdia", box("hdlr", handlerBytes)))),
  ]);
}
