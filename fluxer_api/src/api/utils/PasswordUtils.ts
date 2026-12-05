// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {Config} from '@app/api/Config';
import type argon2 from 'argon2';

const SCRYPT_PREFIX = '$sync_scrypt$';
const SCRYPT_KEY_LEN = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

function scryptAsync(
	password: string,
	salt: string,
	keylen: number,
	options: crypto.ScryptOptions,
): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		crypto.scrypt(password, salt, keylen, options, (error, derivedKey) => {
			if (error) reject(error);
			else resolve(derivedKey);
		});
	});
}

const TEST_ARGON2_OPTIONS: argon2.HashOptions = {
	memoryCost: 1024,
	timeCost: 1,
	parallelism: 1,
};

type Argon2Module = typeof argon2;
let argon2LoadAttempted = false;
let argon2Module: Argon2Module | null = null;

async function loadArgon2(): Promise<Argon2Module | null> {
	if (argon2LoadAttempted) {
		return argon2Module;
	}
	argon2LoadAttempted = true;
	try {
		const imported = await import('argon2');
		argon2Module = (imported.default ?? imported) as unknown as Argon2Module;
	} catch {
		argon2Module = null;
	}
	return argon2Module;
}

async function hashWithScrypt(password: string): Promise<string> {
	const salt = crypto.randomBytes(16).toString('hex');
	const derived = (await scryptAsync(password, salt, SCRYPT_KEY_LEN, {
		N: SCRYPT_N,
		r: SCRYPT_R,
		p: SCRYPT_P,
	})) as Buffer;
	return `${SCRYPT_PREFIX}${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}

async function verifyWithScrypt(password: string, passwordHash: string): Promise<boolean> {
	const parts = passwordHash.slice(SCRYPT_PREFIX.length).split('$');
	if (parts.length !== 5) {
		return false;
	}
	const [nStr, rStr, pStr, salt, expectedHex] = parts;
	const N = Number.parseInt(nStr, 10);
	const r = Number.parseInt(rStr, 10);
	const p = Number.parseInt(pStr, 10);
	if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
		return false;
	}
	const expected = Buffer.from(expectedHex, 'hex');
	const derived = (await scryptAsync(password, salt, expected.length, {N, r, p})) as Buffer;
	return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

export async function hashPassword(password: string): Promise<string> {
	const argon2Impl = await loadArgon2();
	if (argon2Impl) {
		const options = Config.dev.testModeEnabled ? TEST_ARGON2_OPTIONS : undefined;
		return argon2Impl.hash(password, options);
	}
	return hashWithScrypt(password);
}

export async function verifyPassword({
	password,
	passwordHash,
}: {
	password: string;
	passwordHash: string;
}): Promise<boolean> {
	if (passwordHash.startsWith(SCRYPT_PREFIX)) {
		return verifyWithScrypt(password, passwordHash);
	}
	const argon2Impl = await loadArgon2();
	if (!argon2Impl) {
		// Perform equivalent CPU work before returning false when native argon2 is unavailable
		await scryptAsync(password, 'sync-dummy-salt', 32, {N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P});
		return false;
	}
	return argon2Impl.verify(passwordHash, password);
}
