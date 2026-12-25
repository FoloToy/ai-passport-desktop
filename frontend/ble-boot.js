// Loads the Bluetooth protocol library & Motion input engine (ES modules) for the classic scripts.
import * as PB from './passport-ble/index.js';
import * as bridge from './ble-bridge.js';
import * as MotionInput from './motion-input.js';
import { crc32 } from './passport-ble/crypto.js';

window.PB = { ...PB, bridge, crc32 };
window.MotionInput = MotionInput;
window.dispatchEvent(new Event('pb-ready'));
window.dispatchEvent(new Event('motion-input-ready'));
