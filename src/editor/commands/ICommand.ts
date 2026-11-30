"use strict";
export interface ICommand {
    execute(): Thenable<unknown>;
}
