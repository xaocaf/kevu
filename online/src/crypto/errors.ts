export class VaultError extends Error {
  override name = 'VaultError';
}
export class WrongPassword extends VaultError {
  override name = 'WrongPassword';
}
export class CorruptVault extends VaultError {
  override name = 'CorruptVault';
}
export class WeakPassword extends VaultError {
  override name = 'WeakPassword';
}
