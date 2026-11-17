/**
 * Xrm.Device: capture, barcode, position and file picking with host-capability checks, bounded decoding and normalized files. The host reports
 * file size in KB; the SDK's `sizeBytes` is the decoded byte length. Native capture already buffers before returning, so the SDK can only refuse
 * to decode or copy beyond its own budget. Host errors are not guessed to be cancellations: an unrecognized error is HOST_OPERATION_FAILED.
 */
import { callAsync, isObject, part, read } from './host.js';
import { invalidArgument, invalidResult } from './errors.js';
import { isText, onlyKeys, signalOf } from './values.js';

type Rec = Readonly<Record<string, unknown>>;
export const MAX_DEVICE_FILE_BYTES = 32 * 1024 * 1024;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const bad = (operation: string) => invalidArgument(operation);

function decodeFile(value: unknown, operation: string): Rec {
  const invalid = () => invalidResult(operation);
  if (!isObject(value)) throw invalid();
  const fileName = read(value, 'fileName', operation);
  const fileContent = read(value, 'fileContent', operation);
  const mimeType = read(value, 'mimeType', operation);
  if (!isText(fileName, 1_024) || !isText(mimeType, 256) || typeof fileContent !== 'string') throw invalid();
  // Refuse before any decode: the budget is checked on the encoded length so an oversized capture is never copied.
  if (fileContent.length > Math.ceil((MAX_DEVICE_FILE_BYTES * 4) / 3) + 4 || fileContent.length % 4 !== 0 || !BASE64.test(fileContent)) throw invalidResult(operation);
  const text = atob(fileContent);
  if (text.length > MAX_DEVICE_FILE_BYTES) throw invalidResult(operation);
  const data = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) data[index] = text.charCodeAt(index);
  return Object.freeze({ name: fileName, contentType: mimeType, sizeBytes: data.byteLength, data });
}

const optionalNumber = (value: unknown): value is number | undefined => value === undefined || (typeof value === 'number' && Number.isFinite(value));

export function createDevice(host: object): Rec {
  const device = () => part(host, 'Device');
  const file = async (operation: string, method: string, options: unknown, ...args: unknown[]): Promise<Rec> => decodeFile(await callAsync(signalOf(options, operation), device(), method, ...args), operation);
  return Object.freeze({
    captureAudio: (options?: unknown) => file('device.captureAudio', 'captureAudio', options),
    captureVideo: (options?: unknown) => file('device.captureVideo', 'captureVideo', options),
    captureImage(imageOptions?: unknown, options?: unknown): Promise<Rec> {
      const operation = 'device.captureImage';
      let native: Record<string, unknown> | undefined;
      if (imageOptions !== undefined) {
        if (!isObject(imageOptions) || Array.isArray(imageOptions)) throw bad(operation);
        onlyKeys(imageOptions, ['allowEdit', 'quality', 'width', 'height'], operation);
        const given = imageOptions as Rec;
        const dimension = (value: unknown) => value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
        if ((given.allowEdit !== undefined && typeof given.allowEdit !== 'boolean') || (given.quality !== undefined && !(typeof given.quality === 'number' && Number.isInteger(given.quality) && given.quality >= 0 && given.quality <= 100)) || !dimension(given.width) || !dimension(given.height) || (given.width === undefined) !== (given.height === undefined)) throw bad(operation);
        native = { ...given };
      }
      return file(operation, 'captureImage', options, ...(native === undefined ? [] : [native]));
    },
    async getBarcodeValue(options?: unknown): Promise<string> {
      const operation = 'device.getBarcodeValue';
      const value = await callAsync<unknown>(signalOf(options, operation), device(), 'getBarcodeValue');
      if (!isText(value, 8_192)) throw invalidResult(operation);
      return value;
    },
    async getCurrentPosition(options?: unknown): Promise<Rec> {
      const operation = 'device.getCurrentPosition';
      const found = await callAsync<unknown>(signalOf(options, operation), device(), 'getCurrentPosition');
      const coords = isObject(found) ? read(found, 'coords', operation) : undefined;
      const timestamp = isObject(found) ? read(found, 'timestamp', operation) : undefined;
      const required = (value: unknown): number => { if (typeof value !== 'number' || !Number.isFinite(value)) throw invalidResult(operation); return value; };
      const nullable = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
      if (!isObject(coords) || typeof timestamp !== 'number') throw invalidResult(operation);
      const at = (name: string): unknown => read(coords, name, operation);
      return Object.freeze({ coords: Object.freeze({ latitude: required(at('latitude')), longitude: required(at('longitude')), accuracy: required(at('accuracy')), altitude: nullable(at('altitude')), altitudeAccuracy: nullable(at('altitudeAccuracy')), heading: nullable(at('heading')), speed: nullable(at('speed')) }), timestamp });
    },
    async pickFile(fileOptions?: unknown, options?: unknown): Promise<readonly Rec[]> {
      const operation = 'device.pickFile';
      let native: Record<string, unknown> | undefined;
      if (fileOptions !== undefined) {
        if (!isObject(fileOptions) || Array.isArray(fileOptions)) throw bad(operation);
        onlyKeys(fileOptions, ['accept', 'allowMultipleFiles', 'maximumAllowedFileSize'], operation);
        const given = fileOptions as Rec;
        if ((given.accept !== undefined && !['audio', 'video', 'image'].includes(given.accept as string)) || (given.allowMultipleFiles !== undefined && typeof given.allowMultipleFiles !== 'boolean') || !optionalNumber(given.maximumAllowedFileSize) || (typeof given.maximumAllowedFileSize === 'number' && given.maximumAllowedFileSize <= 0)) throw bad(operation);
        native = { ...given };
      }
      const found = await callAsync<unknown>(signalOf(options, operation), device(), 'pickFile', ...(native === undefined ? [] : [native]));
      if (!Array.isArray(found) || found.length > 100) throw invalidResult(operation);
      return Object.freeze(found.map((entry) => decodeFile(entry, operation)));
    },
  });
}
