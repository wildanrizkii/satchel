package auth

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
)

const (
	pbkdf2KDF        = "pbkdf2-sha256"
	pbkdf2Iterations = 100000
	passwordSaltLen  = 32
	passwordKeyLen   = 32
)

func HashPassword(plain string) (kdf, saltHex, hashHex string, err error) {
	salt := make([]byte, passwordSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", "", "", fmt.Errorf("generate password salt: %w", err)
	}
	dk, err := pbkdf2.Key(sha256.New, plain, salt, pbkdf2Iterations, passwordKeyLen)
	if err != nil {
		return "", "", "", fmt.Errorf("derive password key: %w", err)
	}
	return pbkdf2KDF, hex.EncodeToString(salt), hex.EncodeToString(dk), nil
}

func VerifyPassword(plain, kdf, saltHex, hashHex string) bool {
	if kdf != pbkdf2KDF {
		return false
	}
	salt, err := hex.DecodeString(saltHex)
	if err != nil || len(salt) != passwordSaltLen {
		return false
	}
	want, err := hex.DecodeString(hashHex)
	if err != nil || len(want) != passwordKeyLen {
		return false
	}
	got, err := pbkdf2.Key(sha256.New, plain, salt, pbkdf2Iterations, len(want))
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(got, want) == 1
}
