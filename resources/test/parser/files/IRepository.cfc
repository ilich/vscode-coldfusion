/**
 * What every repository offers.
 */
interface displayname="IRepository" {

    /**
     * Finds one entity, or null.
     */
    public any function find(required numeric id);

    public array function findAll(struct filter = {}, string orderBy = "id");

    public void function save(required any entity);

    public boolean function delete(required numeric id)
}
