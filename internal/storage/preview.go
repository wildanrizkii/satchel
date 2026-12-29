package storage

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

type PreviewInfo struct {
	Kind            string `json:"kind"`
	ContentType     string `json:"content_type"`
	ForceAttachment bool   `json:"force_attachment"`
	IsValidPDF      bool   `json:"is_valid_pdf"`
}

var (
	activeExtensions = map[string]struct{}{
		".html":  {},
		".htm":   {},
		".xhtml": {},
		".svg":   {},
		".xml":   {},
		".js":    {},
		".mjs":   {},
	}
	imageContentTypes = map[string]string{
		".png":  "image/png",
		".jpg":  "image/jpeg",
		".jpeg": "image/jpeg",
		".gif":  "image/gif",
		".webp": "image/webp",
		".avif": "image/avif",
		".bmp":  "image/bmp",
		".ico":  "image/x-icon",
	}
	videoContentTypes = map[string]string{
		".mp4":  "video/mp4",
		".webm": "video/webm",
		".mov":  "video/quicktime",
		".m4v":  "video/mp4",
		".ogv":  "video/ogg",
	}
	audioContentTypes = map[string]string{
		".mp3":  "audio/mpeg",
		".wav":  "audio/wav",
		".ogg":  "audio/ogg",
		".m4a":  "audio/mp4",
		".aac":  "audio/aac",
		".flac": "audio/flac",
		".opus": "audio/opus",
	}
	safeTextExtensions = map[string]struct{}{
		".txt":  {},
		".md":   {},
		".log":  {},
		".json": {},
		".csv":  {},
		".yaml": {},
		".yml":  {},
		".toml": {},
		".ini":  {},
		".conf": {},
		".env":  {},
		".go":   {},
		".ts":   {},
		".tsx":  {},
		".py":   {},
		".rs":   {},
		".sql":  {},
		".sh":   {},
		".css":  {},
	}
)

func ClassifyPreview(name string, firstBytes []byte) PreviewInfo {
	ext := strings.ToLower(filepath.Ext(name))
	if _, active := activeExtensions[ext]; active {
		return PreviewInfo{
			Kind:            "download",
			ContentType:     "application/octet-stream",
			ForceAttachment: true,
		}
	}
	if ext == ".pdf" {
		if bytes.HasPrefix(firstBytes, []byte("%PDF-")) {
			return PreviewInfo{
				Kind:        "pdf",
				ContentType: "application/pdf",
				IsValidPDF:  true,
			}
		}
		return PreviewInfo{
			Kind:            "download",
			ContentType:     "application/octet-stream",
			ForceAttachment: true,
		}
	}
	if ct, ok := imageContentTypes[ext]; ok {
		return PreviewInfo{Kind: "image", ContentType: ct}
	}
	if ct, ok := videoContentTypes[ext]; ok {
		return PreviewInfo{Kind: "video", ContentType: ct}
	}
	if ct, ok := audioContentTypes[ext]; ok {
		return PreviewInfo{Kind: "audio", ContentType: ct}
	}
	if _, ok := safeTextExtensions[ext]; ok {
		return PreviewInfo{Kind: "text", ContentType: "text/plain; charset=utf-8"}
	}
	return PreviewInfo{
		Kind:            "download",
		ContentType:     "application/octet-stream",
		ForceAttachment: true,
	}
}

func IsTextPreviewable(name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	if _, ok := safeTextExtensions[ext]; ok {
		return true
	}
	_, active := activeExtensions[ext]
	return active
}

func (m *Manager) StreamZip(ctx context.Context, ownerID string, relPaths []string, w io.Writer) error {
	root, _, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return err
	}
	defer root.Close()

	zw := zip.NewWriter(w)
	seen := make(map[string]struct{})

	for _, rawPath := range relPaths {
		if err := ctx.Err(); err != nil {
			_ = zw.Close()
			return err
		}
		rel, err := CleanRelPath(rawPath)
		if err != nil {
			_ = zw.Close()
			return err
		}
		info, err := lstatNoSymlink(root, rel)
		if err != nil {
			_ = zw.Close()
			return err
		}
		if info.IsDir() {
			if err := zipDir(ctx, root, zw, rel, seen); err != nil {
				_ = zw.Close()
				return err
			}
			continue
		}
		if info.Mode().IsRegular() {
			if err := zipFile(ctx, root, zw, rel, seen); err != nil {
				_ = zw.Close()
				return err
			}
			continue
		}
		_ = zw.Close()
		return fmt.Errorf("%w: unsupported entry type", ErrInvalidPath)
	}
	return zw.Close()
}

func zipDir(ctx context.Context, root *os.Root, zw *zip.Writer, dirRel string, seen map[string]struct{}) error {
	entries, err := readDirEntries(root, dirRel)
	if err != nil {
		return err
	}
	if len(entries) == 0 && dirRel != "" {
		dirName := dirRel + "/"
		if _, dup := seen[dirName]; !dup {
			seen[dirName] = struct{}{}
			if _, err := zw.Create(dirName); err != nil {
				return err
			}
		}
		return nil
	}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		mode := entry.Type()
		if mode&os.ModeSymlink != 0 || (!mode.IsDir() && !mode.IsRegular()) {
			continue
		}
		childRel := joinRel(dirRel, entry.Name())
		if mode.IsDir() {
			if err := zipDir(ctx, root, zw, childRel, seen); err != nil {
				return err
			}
			continue
		}
		if err := zipFile(ctx, root, zw, childRel, seen); err != nil {
			return err
		}
	}
	return nil
}

func zipFile(ctx context.Context, root *os.Root, zw *zip.Writer, fileRel string, seen map[string]struct{}) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if _, dup := seen[fileRel]; dup {
		return nil
	}
	info, err := lstatNoSymlink(root, fileRel)
	if err != nil {
		return err
	}
	header, err := zip.FileInfoHeader(info)
	if err != nil {
		return err
	}
	header.Name = fileRel
	header.Method = zip.Deflate

	ew, err := zw.CreateHeader(header)
	if err != nil {
		return err
	}
	f, err := root.Open(toOSPath(fileRel))
	if err != nil {
		return mapRootErr(err)
	}
	_, copyErr := io.Copy(ew, f)
	closeErr := f.Close()
	if copyErr != nil {
		return copyErr
	}
	if closeErr != nil {
		return closeErr
	}
	seen[fileRel] = struct{}{}
	return nil
}
