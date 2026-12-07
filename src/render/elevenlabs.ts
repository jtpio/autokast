import { VOICE_KEY } from './voice.ts';

const API = 'https://api.elevenlabs.io/v1';

/**
 * Asks the ElevenLabs API for an audio file. `option` and `what` name the render option
 * and its result in the errors, and `hints` adds advice to the error of a status. The API
 * needs the `ELEVENLABS_API_KEY` environment variable.
 */
export async function requestAudio(
  endpoint: string,
  body: Record<string, unknown>,
  option: string,
  what: string,
  hints: Record<number, string> = {},
): Promise<Buffer> {
  const key = process.env[VOICE_KEY];
  if (!key) {
    throw new Error(
      `The ${option} option needs an ElevenLabs API key: set the ${VOICE_KEY} environment variable.`,
    );
  }
  let response: Response;
  try {
    response = await fetch(`${API}/${endpoint}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (error) {
    const cause = error instanceof Error ? ((error.cause as Error)?.message ?? error.message) : '';
    throw new Error(
      `The ${option} option needs the ElevenLabs API, and the request failed: ${cause}`,
    );
  }
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as {
      detail?: { message?: string } | string;
    } | null;
    const detail = typeof data?.detail === 'string' ? data.detail : data?.detail?.message;
    throw new Error(
      `ElevenLabs did not give ${what} (status ${response.status})` +
        (detail ? `: ${detail}` : '.') +
        (hints[response.status] ?? ''),
    );
  }
  return Buffer.from(await response.arrayBuffer());
}
