// A minimal zip reader, enough for the Lucee docs export: stored and deflated entries, no zip64,
// no encryption, no multi-disk archives. Node has no built-in unzip, and this avoids a dependency.
import * as zlib from "node:zlib";

export interface ZipEntry {
    /** The entry's path inside the archive, with "/" separators. Directories end with "/". */
    name: string;
    data: Buffer;
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_HEADER = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;

/** Finds the end-of-central-directory record, which sits in the last 22 bytes plus an optional comment. */
function findEndOfCentralDirectory(zip: Buffer): number {
    const earliest = Math.max(0, zip.length - 22 - 0xffff);
    for (let offset = zip.length - 22; offset >= earliest; offset--) {
        if (zip.readUInt32LE(offset) === END_OF_CENTRAL_DIRECTORY) {
            return offset;
        }
    }

    throw new Error("Not a zip file: end of central directory not found.");
}

/** Reads every entry of a zip archive into memory and checks each one's CRC-32. */
export function readZip(zip: Buffer): ZipEntry[] {
    if (zip.length < 22) {
        throw new Error("Not a zip file: too short.");
    }

    const end = findEndOfCentralDirectory(zip);
    const count = zip.readUInt16LE(end + 10);
    const directoryOffset = zip.readUInt32LE(end + 16);
    if (count === 0xffff || directoryOffset === 0xffffffff) {
        throw new Error("Zip64 archives are not supported.");
    }

    const entries: ZipEntry[] = [];
    let offset = directoryOffset;
    for (let i = 0; i < count; i++) {
        if (zip.readUInt32LE(offset) !== CENTRAL_DIRECTORY_HEADER) {
            throw new Error(`Corrupt zip: bad central directory header at ${offset}.`);
        }

        const flags = zip.readUInt16LE(offset + 8);
        const method = zip.readUInt16LE(offset + 10);
        const crc = zip.readUInt32LE(offset + 16);
        const compressedSize = zip.readUInt32LE(offset + 20);
        const size = zip.readUInt32LE(offset + 24);
        const nameLength = zip.readUInt16LE(offset + 28);
        const extraLength = zip.readUInt16LE(offset + 30);
        const commentLength = zip.readUInt16LE(offset + 32);
        const localOffset = zip.readUInt32LE(offset + 42);
        const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
        offset += 46 + nameLength + extraLength + commentLength;

        if (flags & 0x1) {
            throw new Error(`Encrypted zip entries are not supported: ${name}`);
        }

        if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
            throw new Error("Zip64 archives are not supported.");
        }

        if (zip.readUInt32LE(localOffset) !== LOCAL_FILE_HEADER) {
            throw new Error(`Corrupt zip: bad local header for ${name}.`);
        }

        // The local header repeats the name and has its own extra field, which may differ in length.
        const dataStart = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
        const raw = zip.subarray(dataStart, dataStart + compressedSize);
        let data: Buffer;
        if (method === STORED) {
            data = Buffer.from(raw);
        } else if (method === DEFLATED) {
            data = zlib.inflateRawSync(raw);
        } else {
            throw new Error(`Unsupported compression method ${method} for ${name}.`);
        }

        if (data.length !== size || zlib.crc32(data) !== crc) {
            throw new Error(`Corrupt zip: ${name} failed its size or CRC-32 check.`);
        }

        entries.push({ name, data });
    }

    return entries;
}
