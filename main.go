package main

import (
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"syscall"
	"time"

	"github.com/FoloToy/ai-passport-desktop/internal/ble"
	"github.com/FoloToy/ai-passport-desktop/internal/desktop"
	"github.com/FoloToy/ai-passport-desktop/pkg/account"
	"github.com/FoloToy/ai-passport-desktop/pkg/device"
	"github.com/FoloToy/ai-passport-desktop/pkg/esp"
	"github.com/FoloToy/ai-passport-desktop/pkg/factory"
	"github.com/FoloToy/ai-passport-desktop/pkg/flasher"
	"github.com/FoloToy/ai-passport-desktop/pkg/instance"
	"github.com/FoloToy/ai-passport-desktop/pkg/settings"
	"github.com/FoloToy/ai-passport-desktop/pkg/syncer"
)

var version = "0.10.13-dev"

func appTitle() string { return settings.ProductName() }

func main() {
	headless := flag.Bool("headless", false, "Serve the UI on a private loopback HTTP listener (development)")
	address := flag.String("listen", "127.0.0.1:0", "Loopback listener for -headless")
	selfTest := flag.Bool("self-test", false, "Check the bundled flasher stub and factory firmware, print JSON and exit")
	stateDir := flag.String("state-dir", "", "Override the private settings directory")
	originFlag := flag.String("origin", "", "Community site origin")
	flag.Parse()
	if *selfTest {
		runSelfTest()
		return
	}

	dir := *stateDir
	if dir == "" {
		var err error
		if dir, err = settings.StateDir(); err != nil {
			log.Fatal(err)
		}
	}
	store, err := settings.Open(dir)
	if err != nil {
		log.Fatal(err)
	}
	unlock, err := instance.Acquire(dir)
	if err != nil {
		log.Fatal(err)
	}
	defer unlock()
	if err := store.MigrateLibrary(); err != nil {
		log.Print("library: ", err)
	}

	activeOrigin := *originFlag
	if activeOrigin == "" {
		activeOrigin = store.Get().EffectiveOrigin()
	}

	runner := device.Runner{}
	sync := syncer.New(syncer.NewClient(activeOrigin, version))
	flash := flasher.New(runner)
	server := desktop.New(version, store, sync, flash, runner)
	server.Reveal = reveal
	server.StateDir = dir
	acctDir := dir
	if activeOrigin == settings.OriginGlobal {
		acctDir = dir + string(os.PathSeparator) + "global"
	}
	if acct, err := account.New(activeOrigin, "AIPassportPlays/"+version+" (desktop)", acctDir); err == nil {
		server.Account = acct
	} else {
		log.Print("account: ", err)
	}
	server.InitTelemetry()
	defer server.CloseTelemetry()
	bridge := ble.New(newRadio())
	defer bridge.Close()
	server.BLE = bridge
	server.CheckUpdatesInBackground()

	if *headless {
		serveLoopback(server, *address, sync, func(url string) { fmt.Println(appTitle() + " " + version + " " + url) })
		<-interrupted()
		return
	}

	runUI(server, flash, sync)
}

func reveal(path string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", path).Start()
	case "windows":
		return exec.Command("explorer", path).Start()
	default:
		return exec.Command("xdg-open", path).Start()
	}
}

// serveLoopback serves the UI on a private 127.0.0.1 listener for development.
// ready gets the page URL. The server stops when the process exits.
func serveLoopback(server *desktop.Server, address string, sync *syncer.Manager, ready func(url string)) {
	host, _, err := net.SplitHostPort(address)
	if err != nil || host != "127.0.0.1" {
		log.Fatal("the UI listener must use 127.0.0.1")
	}
	listener, err := net.Listen("tcp", address)
	if err != nil {
		log.Fatal(err)
	}
	if server.OpenURL == nil {
		server.OpenURL = func(url string) error { log.Print("open ", url); return nil }
	}
	httpServer := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Host != listener.Addr().String() {
				http.Error(w, "Invalid Host", http.StatusForbidden)
				return
			}
			server.ServeHTTP(w, r)
		}),
		ReadHeaderTimeout: 5 * time.Second,
	}
	go func() {
		if err := httpServer.Serve(listener); err != nil && err != http.ErrServerClosed {
			log.Print(err)
		}
	}()
	ready("http://" + listener.Addr().String() + "/")
}

// interrupted is closed by Ctrl+C.
func interrupted() <-chan os.Signal {
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	return stop
}

// runSelfTest is used by the packaging scripts to check the built app.
func runSelfTest() {
	stub, err := esp.StubSize()
	if err == nil {
		err = factory.Verify()
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "self-test failed:", err)
		os.Exit(1)
	}
	fmt.Printf(`{"passed":true,"version":%q,"edition":%q,"origin":%q,"chip":"ESP32-C3","stub_bytes":%d,"factory":%q}`+"\n", version, settings.BuildEdition, settings.DefaultOrigin(), stub, factory.Version)
}
