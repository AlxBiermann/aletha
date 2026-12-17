import { Component, DestroyRef, Injectable, computed, effect, inject } from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute } from "@angular/router";
import { HttpClient } from "@angular/common/http";
import { Observable } from "rxjs";

@Injectable({ providedIn: "root" })
export class OrderEvents {
  private readonly http = inject(HttpClient);
  last = "";

  constructor() {
    this.http.get<string>("/api/last").subscribe((last) => (this.last = last));
  }
}

@Component({ selector: "app-order", template: "{{ id() }} {{ lines$ | async }}" })
export class OrderComponent {
  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly http = inject(HttpClient);
  readonly params = toSignal(this.route.paramMap);
  readonly id = computed(() => this.params()?.get("id") ?? "");
  readonly lines$: Observable<string[]> = this.http.get<string[]>("/api/lines");
  title = "";

  constructor() {
    effect(() => localStorage.setItem("lastOrder", this.id()));
  }

  ngOnInit(): void {
    this.route.title.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((title) => {
      this.title = title ?? "";
    });
  }

  readonly cancel = (): void => {
    this.http.delete("/api/orders").subscribe();
  };

  save(): void {
    this.http.post("/api/orders", { id: this.id() }).subscribe();
  }
}
