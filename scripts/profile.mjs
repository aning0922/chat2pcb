import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

// The destination may not exist yet. Resolve the nearest existing ancestor
// so /tmp and /private/tmp identify one profile and one work directory.
export async function canonicalTarget(dir) {
  try { return await realpath(dir); }
  catch (error) {
    const parent = path.dirname(dir);
    if (error.code !== 'ENOENT' || parent === dir) throw error;
    return path.join(await canonicalTarget(parent),path.basename(dir));
  }
}

const placeholder = 'jlc-profile-' + '0'.repeat(64);
const digest = text => 'jlc-profile-' + createHash('sha256').update(text).digest('hex');

// The digest covers the complete generated profile, including paths and version.
// Editing it by hand transfers ownership to the user, even if the name is unchanged.
export function signedProfile(render) {
  const text = render(placeholder);
  return text.replace(placeholder, digest(text));
}

export function profileId(text) {
  const [id] = text.match(/jlc-profile-[0-9a-f]{64}/) ?? [];
  return id && digest(text.replace(id, placeholder)) === id ? id : null;
}

export async function isCurrentProfile(env) {
  if (!env.JLC_EDA_PROFILE_FILE && !env.JLC_EDA_PROFILE_ID) return true;
  try {
    const id = profileId(await readFile(env.JLC_EDA_PROFILE_FILE, 'utf8'));
    return !!id && id === env.JLC_EDA_PROFILE_ID;
  } catch { return false; }
}
