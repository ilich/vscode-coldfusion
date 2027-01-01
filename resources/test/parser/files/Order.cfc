/**
 * An order with lines, built through a static factory.
 * @author Shop team
 */
component accessors="true" extends="BaseModel" implements="IEntity" {

    property name="id" type="numeric" default="0";
    property name="lines" type="array";
    property name="status" type="string" default="new";

    static {
        nextId = 1;
        STATUSES = ["new", "paid", "shipped"];
    }

    static function create(required struct data) {
        var order = new Order();
        order.setId(static.nextId++);
        order.setLines(data.lines ?: []);
        return order;
    }

    public function init() {
        variables.lines = [];
        variables.totals = { net: 0, tax: 0, "gross": 0 };
        return this;
    }

    public numeric function total(numeric taxRate = 0.2) {
        var net = variables.lines.reduce((sum, line) => sum + line.price * line.qty, 0);
        return net * (1 + arguments.taxRate);
    }

    public array function linesOver(required numeric limit) {
        return variables.lines.filter(function(line) {
            return line.price > limit && !line.isFree;
        });
    }

    private void function log(string message) {
        writeLog(text = "order #getId()#: #message#", type = "information");
    }

    public string function describe() {
        var parts = [];
        for (var line in variables.lines) {
            arrayAppend(parts, "#line.qty# x #line.name#");
        }
        var summary = parts.len() ? parts.toList(", ") : "empty";
        switch (variables.status) {
            case "new":
                summary &= " (open)";
                break;
            case "paid":
            case "shipped":
                summary &= " (#variables.status#)";
                break;
            default:
                summary &= " (?)";
        }
        return summary;
    }
}

component name="OrderLine" {
    property name="name" type="string";
    property name="qty" type="numeric" default="1";

    function subtotal() {
        return this.price * this.qty;
    }
}
