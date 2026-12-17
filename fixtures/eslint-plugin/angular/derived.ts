import { Component, Directive, Input, effect, input, signal } from "@angular/core";

@Component({ selector: "app-cart", template: "{{ total() }}" })
export class CartComponent {
  readonly price = input.required<number>();
  readonly quantity = input(1);
  readonly total = signal(0);

  constructor() {
    effect(() => this.total.set(this.price() * this.quantity()));
  }
}

@Directive({ selector: "[appLabel]" })
export class LabelDirective {
  @Input() appLabel = "";
  label = "";

  ngOnChanges(): void {
    if (this.appLabel) this.label = this.appLabel.trim();
    else this.label = "Untitled";
  }
}
