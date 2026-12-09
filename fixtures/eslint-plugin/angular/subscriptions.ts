import { Component as NgComponent, Directive, DestroyRef, inject } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute } from "@angular/router";
import { HttpClient } from "@angular/common/http";
import { interval, map } from "rxjs";

@NgComponent({ selector: "app-order", template: "{{ id }}" })
export class OrderComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly http = inject(HttpClient);
  private readonly ticks = interval(1000).subscribe(() => this.count++);
  count = 0;
  id = "";

  constructor() {
    this.route.params.subscribe((params) => (this.id = String(params["id"])));
  }

  ngOnInit(): void {
    this.http.get<string[]>("/api/lines")["subscribe"]((lines) => this.show(lines));
  }

  save(): void {
    this.http.post("/api/orders", { id: this.id }).subscribe();
  }

  private show(lines: string[]): void {
    this.count = lines.length;
  }
}

@Directive({ selector: "[appTrack]" })
export class TrackDirective {
  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);

  ngAfterViewInit(): void {
    const follow = () => this.route.fragment.pipe(map(String)).subscribe(console.log);
    follow();
    this.route.data.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(console.log);
  }
}
