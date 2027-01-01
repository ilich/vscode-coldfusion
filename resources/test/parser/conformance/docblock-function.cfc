component {
    /**
     * Says hi.
     * @name The name.
     */
    public string function hi(required string name, numeric n = 1) returnformat="json" {
        return name;
    }
}
