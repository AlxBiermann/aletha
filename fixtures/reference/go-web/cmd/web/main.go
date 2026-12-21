package main

import (
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"time"

	"example.com/reference-app/internal/web"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "address to listen on; port 0 takes a free port")
	flag.Parse()
	if err := serve(*addr); err != nil {
		log.Fatal(err)
	}
}

func serve(addr string) error {
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	fmt.Printf("reference-web listening on http://%s\n", listener.Addr())
	server := &http.Server{Handler: web.Handler(), ReadHeaderTimeout: 5 * time.Second}
	return server.Serve(listener)
}
