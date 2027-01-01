/**
 * Specs for the Order model, in the style of TestBox's BDD suites.
 */
component extends="testbox.system.BaseSpec" {

    function beforeAll() {
        variables.factory = new tests.helpers.Factory();
    }

    function afterAll() {
        structClear(variables);
    }

    function run() {
        describe("Order", () => {

            beforeEach(function(currentSpec) {
                variables.order = factory.order(lines = 2);
            });

            it("starts as a new order", () => {
                expect(order.getStatus()).toBe("new");
                expect(order.getLines()).toHaveLength(2);
            });

            it("adds tax to the total", function() {
                var total = order.total(taxRate = 0.1);
                expect(total).toBeCloseTo(22, 2);
                expect(() => order.total(-1)).toThrow(type = "InvalidArgument");
            });

            describe("lines over a limit", () => {
                it("keeps only the expensive lines", () => {
                    var lines = order.linesOver(limit = 5);
                    expect(lines).toBeArray().notToBeEmpty();
                    expect(lines.every((l) => l.price > 5)).toBeTrue();
                });

                xit("ignores free lines (pending)", () => {
                    fail("not written yet");
                });
            });

            it(title = "describes itself", body = function(data) {
                expect(order.describe()).toInclude("x");
            }, data = { n: 1 }, skip = false);
        });

        describe(title = "Order.create", labels = "static", body = () => {
            it("numbers orders one after another", () => {
                var a = Order::create({ lines: [] });
                var b = Order::create({});
                expect(b.getId()).toBe(a.getId() + 1);
            });
        });
    }
}
