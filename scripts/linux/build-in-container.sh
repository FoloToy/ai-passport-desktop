#!/bin/bash
# Runs inside ubuntu:22.04 (see scripts/package-linux.sh). /src is the read-only
# source tree, /out the output directory.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
rm -f /etc/apt/apt.conf.d/docker-clean   # keep downloaded .debs in the mounted cache
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl build-essential pkg-config \
  libgtk-3-dev libwebkit2gtk-4.1-dev dpkg-dev >/dev/null

go_version=go1.26.0
if [ ! -x /opt/go-cache/go/bin/go ] || [ "$(/opt/go-cache/go/bin/go env GOVERSION)" != "$go_version" ]; then
  rm -rf /opt/go-cache/go
  tarball=$go_version.linux-$ARCH.tar.gz
  curl -fsSL "https://go.dev/dl/$tarball" -o /tmp/go.tgz || curl -fsSL "https://golang.google.cn/dl/$tarball" -o /tmp/go.tgz
  tar -C /opt/go-cache -xzf /tmp/go.tgz
fi
export PATH=/opt/go-cache/go/bin:$PATH GOTOOLCHAIN=local GOMODCACHE=/gomod GOCACHE=/tmp/gocache GOFLAGS=-buildvcs=false
cd /src

edition=${EDITION:-cn}
case "$edition" in
  cn)
    pkg_name=ai-passport
    file_prefix=AI-Passport
    display_name="AI Passport"
    homepage="https://ai-passport.folotoy.cn/tools/desktop-app/"
    maintainer="Shanghai SiliconPear Technology Co., Ltd. <legal@folotoy.com>"
    udev_rule=60-ai-passport.rules
    ;;
  global)
    pkg_name=ai-passport-global
    file_prefix=AI-Passport-Global
    display_name="AI Passport Global"
    homepage="https://ai-passport.folotoy.com/tools/desktop-app/"
    maintainer="SiliconPear Technology (Hong Kong) Limited <legal@folotoy.com>"
    udev_rule=60-ai-passport-global.rules
    ;;
  *)
    echo "EDITION must be cn or global (got: $edition)" >&2; exit 1 ;;
esac

tags=production,gtk3
go vet -tags gtk3 ./...
go test -tags gtk3 ./... 2>&1 | grep -v '^?' || { echo 'go test failed' >&2; exit 1; }

work=$(mktemp -d)
ldflags="-s -w -X main.version=$VERSION -X github.com/FoloToy/ai-passport-desktop/pkg/settings.BuildEdition=$edition"
CGO_ENABLED=1 go build -tags "$tags" -trimpath -ldflags "$ldflags" -o "$work/$pkg_name" .
selftest_out=$("$work/$pkg_name" -self-test)
echo "$selftest_out"
echo "$selftest_out" | grep -Fq "\"edition\":\"$edition\""

name=$file_prefix-$VERSION-Linux-$ARCH

desktop_entry=$work/$pkg_name.desktop
if [ "$edition" = global ]; then
  cat > "$desktop_entry" <<DESKTOP
[Desktop Entry]
Type=Application
Name=AI Passport Global
Comment=Browse AI Passport apps and install them on your device (Global edition)
Exec=ai-passport-global
Icon=ai-passport-global
Terminal=false
Categories=Utility;Development;
Keywords=AI Passport;Global;ESP32;firmware;flasher;
StartupNotify=true
DESKTOP
else
  cp scripts/linux/ai-passport.desktop "$desktop_entry"
fi

# .deb ------------------------------------------------------------------------
root=$work/deb
install -Dm755 "$work/$pkg_name" "$root/usr/bin/$pkg_name"
install -Dm644 "$desktop_entry" "$root/usr/share/applications/$pkg_name.desktop"
install -Dm644 assets/icon.png "$root/usr/share/icons/hicolor/1024x1024/apps/$pkg_name.png"
install -Dm644 scripts/linux/60-ai-passport.rules "$root/usr/lib/udev/rules.d/$udev_rule"
doc=$root/usr/share/doc/$pkg_name
install -Dm644 LICENSE "$doc/copyright"
install -Dm644 THIRD_PARTY.md "$doc/THIRD_PARTY.md"
install -Dm644 pkg/esp/stub/LICENSE-APACHE "$doc/esp-flasher-stub/LICENSE-APACHE"
install -Dm644 pkg/esp/stub/LICENSE-MIT "$doc/esp-flasher-stub/LICENSE-MIT"
echo "$COMMIT" > "$doc/source-commit.txt"
mkdir -p "$root/DEBIAN"
replaces_lines=""
if [ "$edition" = cn ]; then
  replaces_lines=$'Replaces: ai-passport-plays\nConflicts: ai-passport-plays\nProvides: ai-passport-plays'
fi
cat > "$root/DEBIAN/control" <<CONTROL
Package: $pkg_name
Version: $VERSION
Architecture: $ARCH
Maintainer: $maintainer
Installed-Size: $(du -sk "$root/usr" | cut -f1)
Depends: libc6 (>= 2.35), libgtk-3-0 | libgtk-3-0t64, libwebkit2gtk-4.1-0
Recommends: bluez
${replaces_lines}
Section: utils
Priority: optional
Homepage: $homepage
Description: $display_name (desktop)
 Browse AI Passport community apps and install them on an AI Passport over USB
 or Bluetooth. Also backs up and restores the firmware.
 Installs a udev rule so the logged-in user can open the device's serial port.
CONTROL
# Strip any empty line left by optional replaces_lines.
sed -i '/^$/d' "$root/DEBIAN/control"
cat > "$root/DEBIAN/postinst" <<'POST'
#!/bin/sh
set -e
if command -v udevadm >/dev/null 2>&1; then
  udevadm control --reload-rules 2>/dev/null || true
  udevadm trigger --subsystem-match=tty --attr-match=idVendor=303a 2>/dev/null || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database -q /usr/share/applications || true; fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then gtk-update-icon-cache -q -t /usr/share/icons/hicolor || true; fi
POST
cp "$root/DEBIAN/postinst" "$root/DEBIAN/postrm"
chmod 755 "$root/DEBIAN/postinst" "$root/DEBIAN/postrm"
dpkg-deb --root-owner-group -Zxz --build "$root" "/out/$name.deb" >/dev/null

# .tar.gz (other distributions) -------------------------------------------------
tdir=$work/$name
install -Dm755 "$work/$pkg_name" "$tdir/$pkg_name"
install -Dm644 "$desktop_entry" "$tdir/$pkg_name.desktop"
install -Dm644 assets/icon.png "$tdir/$pkg_name.png"
install -Dm644 scripts/linux/60-ai-passport.rules "$tdir/$udev_rule"
install -Dm644 scripts/linux/README.txt "$tdir/README.txt"
install -Dm644 LICENSE "$tdir/ThirdParty/LICENSE"
install -Dm644 THIRD_PARTY.md "$tdir/ThirdParty/THIRD_PARTY.md"
install -Dm644 pkg/esp/stub/LICENSE-APACHE "$tdir/ThirdParty/esp-flasher-stub/LICENSE-APACHE"
install -Dm644 pkg/esp/stub/LICENSE-MIT "$tdir/ThirdParty/esp-flasher-stub/LICENSE-MIT"
echo "$COMMIT" > "$tdir/source-commit.txt"
tar -C "$work" --owner=0 --group=0 -czf "/out/$name.tar.gz" "$name"

cd /out
for f in "$name.deb" "$name.tar.gz"; do sha256sum "$f" > "$f.sha256"; done
chown "$HOST_UID:$HOST_GID" "$name".* 2>/dev/null || true
echo "Packaged /out/$name.deb and .tar.gz"
