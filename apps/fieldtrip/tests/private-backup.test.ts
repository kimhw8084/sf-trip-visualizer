import { describe, expect, it } from "vitest"
import { decryptPrivateBackup, encryptPrivateBackup, isEncryptedBackup } from "../src/domain/private-backup"

const passphrase = "winter-train-and-snow"

describe("encrypted private backups", () => {
  it("round trips a private JSON payload without exposing its text", async () => {
    const plaintext = JSON.stringify({ trip: "Hokkaido family draft", confirmationCode: "LOCAL-ONLY" })
    const encrypted = await encryptPrivateBackup(plaintext, passphrase)
    expect(encrypted).not.toContain("Hokkaido")
    expect(encrypted).not.toContain("LOCAL-ONLY")
    expect(isEncryptedBackup(JSON.parse(encrypted))).toBe(true)
    await expect(decryptPrivateBackup(encrypted, passphrase)).resolves.toBe(plaintext)
  })

  it("rejects a short passphrase, a wrong passphrase, and tampered ciphertext", async () => {
    await expect(encryptPrivateBackup("{}", "short")).rejects.toThrow("at least 12")
    const encrypted = await encryptPrivateBackup("{\"ok\":true}", passphrase)
    await expect(decryptPrivateBackup(encrypted, "another-wrong-passphrase")).rejects.toThrow("incorrect")
    const envelope = JSON.parse(encrypted) as { ciphertext: string }
    envelope.ciphertext = `${envelope.ciphertext.slice(0, -4)}AAAA`
    await expect(decryptPrivateBackup(JSON.stringify(envelope), passphrase)).rejects.toThrow("incorrect")
  })

  it("rejects unsupported or cost-amplified envelope parameters before derivation", async () => {
    const encrypted = JSON.parse(await encryptPrivateBackup("{}", passphrase)) as { iterations: number }
    encrypted.iterations = 2_000_000_000
    await expect(decryptPrivateBackup(JSON.stringify(encrypted), passphrase)).rejects.toThrow("not supported")
  })
})
