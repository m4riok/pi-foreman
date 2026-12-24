export class Coding {
  static readonly id = "lightweight";
  static readonly name = "Lightweight";
  static readonly version = 1;

  static ref(name: string) { return Coding.id + "@" + Coding.version + "/" + name; }

  static readonly type = Coding.ref("coding");
  static readonly planning = Coding.ref("planning");
  static readonly implementation = Coding.ref("implementation");
  static readonly review = Coding.ref("review");
}
