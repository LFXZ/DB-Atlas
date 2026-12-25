export interface SecureBundleFile {
  format: 'dbatlas-secure';
  v: 1;
  salt: string;
  iv: string;
  data: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export function isSecureBundle(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as Partial<SecureBundleFile>;
    return parsed?.format === 'dbatlas-secure' && Boolean(parsed.salt && parsed.iv && parsed.data);
  } catch {
    return false;
  }
}

/** 使用密码导出连接包：PBKDF2 派生密钥 + AES-GCM 加密。 */
export async function encryptBundle(value: unknown, password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(value))
  );
  const file: SecureBundleFile = {
    format: 'dbatlas-secure',
    v: 1,
    salt: toBase64(salt),
    iv: toBase64(iv),
    data: toBase64(new Uint8Array(encrypted))
  };
  return JSON.stringify(file, null, 2);
}

/** 解密连接包；密码错误会抛出异常。 */
export async function decryptBundle(text: string, password: string): Promise<unknown> {
  const parsed = JSON.parse(text) as SecureBundleFile;
  if (parsed.format !== 'dbatlas-secure') throw new Error('不是 DB Atlas 加密连接包');
  const salt = fromBase64(parsed.salt);
  const iv = fromBase64(parsed.iv);
  const key = await deriveKey(password, salt);
  try {
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      fromBase64(parsed.data)
    );
    return JSON.parse(new TextDecoder().decode(decrypted));
  } catch {
    throw new Error('密码不正确或文件已损坏');
  }
}
