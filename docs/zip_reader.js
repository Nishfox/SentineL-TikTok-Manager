/**
 * Zero-dependency browser ZIP reader using native DecompressionStream('deflate-raw').
 * Extracts .json text entries strictly in client memory.
 */

const textDecoder = new TextDecoder("utf-8", { fatal: false });

async function inflateRawBytes(bytes) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Il browser non supporta DecompressionStream. Usa un file .json oppure un browser moderno.");
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const arrayBuf = await new Response(stream).arrayBuffer();
  return textDecoder.decode(arrayBuf);
}

function findEndOfCentralDirectory(view) {
  const minOffset = Math.max(0, view.byteLength - 65557);
  for (let i = view.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      return i;
    }
  }
  return -1;
}

export async function extractJsonFilesFromZip(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const eocdOffset = findEndOfCentralDirectory(view);
  if (eocdOffset < 0) {
    throw new Error("Archivio ZIP non valido o corrotto.");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  const results = [];

  for (let i = 0; i < totalEntries; i++) {
    if (cdOffset + 46 > view.byteLength || view.getUint32(cdOffset, true) !== 0x02014b50) {
      break;
    }
    const method = view.getUint16(cdOffset + 10, true);
    const compressedSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);

    const fileName = textDecoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (!fileName.toLowerCase().endsWith(".json")) {
      continue;
    }

    if (localHeaderOffset + 30 > view.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      continue;
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > view.byteLength) {
      continue;
    }

    const slice = bytes.subarray(dataStart, dataEnd);
    let text;
    if (method === 0) {
      text = textDecoder.decode(slice);
    } else if (method === 8) {
      text = await inflateRawBytes(slice);
    } else {
      throw new Error(`Metodo di compressione ZIP non supportato (${method}) per ${fileName}.`);
    }

    results.push({ name: fileName, text });
  }

  return results;
}
