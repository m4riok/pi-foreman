import { Prompt } from "../../../../api.ts";
import { Coding } from "../identity.ts";

export class Instruction extends Prompt {
  constructor(key: string, instructions: string) {
    super();
    this.static = instructions;
    this.register(Coding.id + "." + key);
  }
}
