/**
 * The gamepads a game's page can use directly (WebHID): what they do past the
 * buttons and sticks a browser tells of. The page asks for these, and the
 * desktop shell lets it have these and no other device.
 */

/** A device by its USB vendor and product. */
export interface GamepadModel {
  readonly vendorId: number;
  readonly productId: number;
}

/** Sony's DualSense and DualSense Edge. */
export const DUALSENSE_EDGE: GamepadModel = Object.freeze({ vendorId: 0x054c, productId: 0x0df2 });
export const DIRECT_GAMEPADS: readonly GamepadModel[] = Object.freeze([Object.freeze({ vendorId: 0x054c, productId: 0x0ce6 }), DUALSENSE_EDGE]);

export const sameGamepadModel = (a: Partial<GamepadModel>, b: GamepadModel): boolean => a.vendorId === b.vendorId && a.productId === b.productId;

export const isDirectGamepad = (device: Partial<GamepadModel>): boolean => DIRECT_GAMEPADS.some((model) => sameGamepadModel(device, model));
